import { createHash, randomBytes } from "node:crypto";
import type { Response, Router } from "express";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "@jekro/ledger";
import { CreateAgentSchema, IssueKeySchema, ResourceIdSchema, UpdateAgentSchema } from "@jekro/shared";
import { projectRole } from "../auth.ts";
import { ApiError } from "../middleware/errors.ts";
import { jsonBody } from "../middleware/json.ts";
import { perMinute } from "../middleware/limits.ts";

const columns = 'id, name, allowed_action_types AS "allowedActions", is_active AS active';
const missing = () => new ApiError(404, "Agent or key not found");

function id(value: unknown) {
  const result = ResourceIdSchema.safeParse(value);
  if (!result.success) throw missing();
  return result.data;
}

export function registerAgentRoutes(project: Router, pool: Pool) {
  const issue = perMinute(10);
  function admin<T>(response: Response, operation: (client: PoolClient, projectId: string) => Promise<T>) {
    const { principal, projectId } = response.locals.workflow;
    return withTransaction(pool, async (client) => {
      if (principal.kind !== "person" || principal.demoProjectId ||
          await projectRole(client, projectId, principal.id, true) !== "admin") {
        throw new ApiError(403, "Project access denied");
      }
      return operation(client, projectId);
    });
  }

  project.get("/agents", async (request, response) => {
    response.json(await admin(response, async (client, projectId) =>
      (await client.query(`SELECT ${columns} FROM agents WHERE project_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 100`,
        [projectId, request.query.after === undefined ? null : id(request.query.after)])).rows));
  });

  project.post("/agents", ...jsonBody, async (request, response) => {
    const agent = await admin(response, async (client, projectId) => {
      const input = CreateAgentSchema.safeParse(request.body);
      if (!input.success) throw new ApiError(400, "Invalid agent");
      return (await client.query(
        `INSERT INTO agents(project_id, name, allowed_action_types) VALUES ($1,$2,$3) RETURNING ${columns}`,
        [projectId, input.data.name, input.data.allowedActions],
      )).rows[0];
    });
    response.status(201).json(agent);
  });

  const path = "/agents/:agentId";
  project.patch(path, ...jsonBody, async (request, response) => {
    response.json(await admin(response, async (client, projectId) => {
      const input = UpdateAgentSchema.safeParse(request.body);
      if (!input.success) throw new ApiError(400, "Invalid agent");
      const { rows: [agent] } = await client.query(
        `UPDATE agents SET name=coalesce($3,name), allowed_action_types=coalesce($4,allowed_action_types)
         WHERE project_id=$1 AND id=$2 AND is_active RETURNING ${columns}`,
        [projectId, id(request.params.agentId), input.data.name, input.data.allowedActions],
      );
      if (!agent) throw missing();
      return agent;
    }));
  });

  project.delete(path, async (request, response) => {
    await admin(response, async (client, projectId) => {
      const scope = [projectId, id(request.params.agentId)];
      const result = await client.query("UPDATE agents SET is_active=false WHERE project_id=$1 AND id=$2", scope);
      if (!result.rowCount) throw missing();
      await client.query(`UPDATE agent_keys SET revoked_at=statement_timestamp()
        WHERE project_id=$1 AND agent_id=$2 AND revoked_at IS NULL`, scope);
    });
    response.sendStatus(204);
  });

  project.get(path + "/keys", async (request, response) => {
    response.json(await admin(response, async (client, projectId) => {
      const scope = [projectId, id(request.params.agentId)];
      if (!(await client.query("SELECT FROM agents WHERE project_id=$1 AND id=$2", scope)).rowCount) throw missing();
      return (await client.query(
        `SELECT id, prefix, revoked_at AS "revokedAt" FROM agent_keys
         WHERE project_id=$1 AND agent_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT 100`,
        [...scope, request.query.after === undefined ? null : id(request.query.after)],
      )).rows;
    }));
  });

  project.post(path + "/keys", ...jsonBody, async (request, response) => {
    const credential = await admin(response, async (client, projectId) => {
      if (!IssueKeySchema.safeParse(request.body).success) throw new ApiError(400, "Expected an empty object");
      issue(projectId, response);
      const agentId = id(request.params.agentId);
      const agent = await client.query(
        "SELECT FROM agents WHERE project_id=$1 AND id=$2 AND is_active FOR SHARE", [projectId, agentId],
      );
      if (!agent.rowCount) throw missing();
      const key = "jekro_" + randomBytes(32).toString("base64url");
      const digest = createHash("sha256").update(key).digest("hex");
      const { rows: [row] } = await client.query<{ id: string; prefix: string }>(
        `INSERT INTO agent_keys(project_id,agent_id,key_hash,prefix) VALUES ($1,$2,$3,$4) RETURNING id,prefix`,
        [projectId, agentId, digest, key.slice(0, 14)],
      );
      if (!row) throw new Error("Key not issued");
      return { ...row, key };
    });
    response.status(201).json(credential);
  });

  project.delete(path + "/keys/:keyId", async (request, response) => {
    await admin(response, async (client, projectId) => {
      const result = await client.query(
        `UPDATE agent_keys SET revoked_at=coalesce(revoked_at,statement_timestamp())
         WHERE project_id=$1 AND agent_id=$2 AND id=$3`,
        [projectId, id(request.params.agentId), id(request.params.keyId)],
      );
      if (!result.rowCount) throw missing();
    });
    response.sendStatus(204);
  });
}
