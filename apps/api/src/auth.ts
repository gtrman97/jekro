import { createHash } from "node:crypto";
import { errors, jwtVerify } from "jose";
import type { Request } from "express";
import type { Pool, PoolClient } from "pg";
import { ResourceIdSchema } from "@jekro/shared";
import { ApiError } from "./middleware/errors.ts";

type Role = "admin" | "manager" | "developer" | "submitter";
type Agent = { id: string; projectId: string; allowedActions: string[] };
type AgentPrincipal = Agent & { kind: "agent"; keyHash: string };
export type Person = { kind: "person"; id: string; demoProjectId?: string };
export type Principal = AgentPrincipal | Person;

async function agentForKey(db: Pool | PoolClient, keyHash: string, demoEnabled: boolean, lock = false) {
  const { rows: [agent] } = await db.query<Agent>(
    `SELECT a.id, a.project_id AS "projectId", a.allowed_action_types AS "allowedActions"
     FROM agent_keys k JOIN agents a ON (a.project_id, a.id) = (k.project_id, k.agent_id)
     WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND a.is_active
       AND NOT EXISTS (
         SELECT FROM demo_workspaces d WHERE d.project_id = a.project_id
           AND (NOT $2::boolean OR d.revoked_at IS NOT NULL OR d.expires_at <= statement_timestamp())
       )
     ${lock ? "FOR SHARE OF a, k" : ""}`,
    [keyHash, demoEnabled],
  );
  return agent;
}

export async function authenticate(
  request: Request, pool: Pool, jwtSecret: Uint8Array, demoEnabled = false,
): Promise<Principal> {
  const bearer = /^Bearer ([^\s]+)$/i.exec(request.get("authorization") ?? "")?.[1];
  if (!bearer) throw new ApiError(401, "Authentication required");

  if (/^jekro_[A-Za-z0-9_-]{43}$/.test(bearer)) {
    const keyHash = createHash("sha256").update(bearer).digest("hex");
    const agent = await agentForKey(pool, keyHash, demoEnabled);
    if (!agent) throw new ApiError(401, "Invalid credentials");
    return { kind: "agent", keyHash, ...agent } satisfies Principal;
  }

  try {
    const { payload } = await jwtVerify(bearer, jwtSecret, {
      algorithms: ["HS256"],
      issuer: "jekro",
      audience: "jekro-api",
      requiredClaims: ["sub", "exp"],
    });
    const subject = ResourceIdSchema.safeParse(payload.sub);
    if (subject.success) {
      if (payload.demoProjectId === undefined) return { kind: "person", id: subject.data };
      const scope = ResourceIdSchema.safeParse(payload.demoProjectId);
      if (demoEnabled && scope.success) {
        const session = await pool.query(
          `SELECT 1 FROM demo_workspaces WHERE project_id = $1 AND reviewer_id = $2
             AND revoked_at IS NULL AND expires_at > statement_timestamp()`,
          [scope.data, subject.data],
        );
        if (session.rowCount) return { kind: "person", id: subject.data, demoProjectId: scope.data };
      }
    }
  } catch (error) {
    if (!(error instanceof errors.JOSEError)) throw error;
  }

  throw new ApiError(401, "Invalid credentials");
}

export async function projectRole(db: Pool | PoolClient, projectId: string, userId: string, lock = false) {
  const { rows: [membership] } = await db.query<{ role: Role }>(
    `SELECT role FROM project_memberships WHERE project_id = $1 AND user_id = $2
     ${lock ? "FOR SHARE" : ""}`,
    [projectId, userId],
  );
  return membership?.role;
}

export function canApprove(role: Role | undefined) {
  return role === "admin" || role === "manager";
}

export function canUpdateTickets(role: Role | undefined) {
  return canApprove(role) || role === "developer";
}

export async function recheckProposalAgent(
  client: PoolClient, principal: AgentPrincipal, projectId: string, actionType: string, demoEnabled = false,
) {
  const agent = await agentForKey(client, principal.keyHash, demoEnabled, true);
  if (agent?.id !== principal.id || agent.projectId !== projectId || !agent.allowedActions.includes(actionType)) {
    throw new ApiError(403, "Project access denied");
  }
}

export async function lockDemoSession(client: PoolClient, principal: Person, projectId: string) {
  if (principal.demoProjectId !== projectId) throw new ApiError(403, "Project access denied");

  // Match cleanup's project-first order and reset's workspace-before-membership order.
  const project = await client.query("SELECT id FROM projects WHERE id = $1 FOR KEY SHARE", [projectId]);
  const session = await client.query(
    `SELECT 1 FROM demo_workspaces WHERE project_id = $1 AND reviewer_id = $2
       AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR SHARE`,
    [projectId, principal.id],
  );
  if (!project.rowCount || !session.rowCount) throw new ApiError(401, "Demo session expired");
}
