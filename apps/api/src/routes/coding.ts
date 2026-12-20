import type { Router } from "express";
import type { Pool } from "pg";
import { CodingExecutionSchema, CodingHistorySchema, CodingTaskSchema, DispatchCodingSchema, ResourceIdSchema } from "@jekro/shared";
import { canUpdateTickets, lockDemoSession, projectRole } from "../auth.ts";
import { ApiError } from "../middleware/errors.ts";
import { jsonBody } from "../middleware/json.ts";

const path = "/tickets/:ticketId/coding-executions";
const columns = `id, requested_by AS "requestedBy", provider, task, state, result, failure,
  created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt",
  round(extract(epoch FROM (finished_at - started_at)) * 1000)::float8 AS "durationMs"`;

function id(value: unknown) {
  const parsed = ResourceIdSchema.safeParse(value);
  if (!parsed.success) throw new ApiError(404, "Not found");
  return parsed.data;
}

export function registerCodingRoutes(project: Router, pool: Pool) {
  project.get([path, path + "/:executionId"], async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    if (principal.kind !== "person") throw new ApiError(403, "Project access denied");
    const ticketId = id(request.params.ticketId);
    const executionId = request.params.executionId ? id(request.params.executionId) : null;
    const { rows } = await pool.query(
      `SELECT ${columns} FROM coding_executions
         WHERE project_id = $1 AND ticket_id = $2 AND ($3::uuid IS NULL OR id = $3)
         ORDER BY created_at DESC, id DESC LIMIT 10`, [projectId, ticketId, executionId],
    );
    if (executionId) {
      if (!rows.length) throw new ApiError(404, "Execution not found");
      response.json(CodingExecutionSchema.parse(rows[0]));
      return;
    }
    if (!rows.length && !(await pool.query("SELECT FROM tickets WHERE project_id=$1 AND id=$2", [projectId, ticketId])).rowCount) {
      throw new ApiError(404, "Ticket not found");
    }
    response.json(CodingHistorySchema.parse(rows));
  });

  project.post(path, ...jsonBody, async (request, response) => {
    const { projectId, principal, mayUpdateTickets } = response.locals.workflow;
    if (principal.kind !== "person" || !mayUpdateTickets) throw new ApiError(403, "Project access denied");
    const ticketId = id(request.params.ticketId);
    const input = DispatchCodingSchema.safeParse(request.body);
    if (!input.success) throw new ApiError(400, "Invalid coding request");
    const { requestId, expectedVersion } = input.data;
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query("BEGIN");
      if (principal.demoProjectId) await lockDemoSession(client, principal, projectId);
      if (!canUpdateTickets(await projectRole(client, projectId, principal.id, true))) {
        throw new ApiError(403, "Project access denied");
      }
      const key = [projectId, principal.id, requestId];
      const { rows: [ticket] } = await client.query(
        `SELECT project_id AS "projectId", id AS "ticketId", version AS "baseVersion",
          title, description, acceptance_criteria AS "acceptanceCriteria"
         FROM tickets WHERE project_id=$1 AND id=$2 AND deleted_at IS NULL FOR SHARE`, [projectId, ticketId],
      );
      if (!ticket) throw new ApiError(404, "Ticket not found");
      const task = CodingTaskSchema.parse(ticket);
      // Unique indexes arbitrate both identical retries and competing tickets.
      const inserted = task.baseVersion === expectedVersion && await client.query(
        `INSERT INTO coding_executions(project_id, requested_by, request_id, ticket_id, source_version, task)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [...key, ticketId, expectedVersion, task],
      );
      const { rows: [run] } = await client.query(
        `SELECT ${columns} FROM coding_executions WHERE project_id=$1 AND requested_by=$2 AND request_id=$3`, key,
      );
      if (!run && task.baseVersion !== expectedVersion) throw new ApiError(409, "Ticket changed. Review the latest version.");
      if (!run) throw new ApiError(409, "A coding execution is already active in this project. Try again after it finishes.");
      if (run.task.ticketId !== ticketId || run.task.baseVersion !== expectedVersion) {
        throw new ApiError(409, "Request ID already used for a different task.");
      }
      const execution = CodingExecutionSchema.parse(run);
      if (principal.demoProjectId) await lockDemoSession(client, principal, projectId);
      await client.query("COMMIT");
      response.status(inserted && inserted.rowCount ? 201 : 200).json(execution);
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
      throw error;
    } finally {
      client.release(discard);
    }
  });
}
