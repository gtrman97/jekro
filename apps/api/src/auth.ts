import { createHash } from "node:crypto";
import { errors, jwtVerify } from "jose";
import type { Request } from "express";
import type { Pool, PoolClient } from "pg";
import { ResourceIdSchema } from "@jekro/shared";
import { ApiError } from "./middleware/errors.ts";

type Role = "admin" | "manager" | "developer" | "submitter";
type Agent = { id: string; projectId: string; allowedActions: string[] };
type AgentPrincipal = Agent & { kind: "agent"; keyHash: string };
export type Principal = AgentPrincipal | { kind: "person"; id: string };

async function agentForKey(db: Pool | PoolClient, keyHash: string, lock = false) {
  const { rows: [agent] } = await db.query<Agent>(
    `SELECT a.id, a.project_id AS "projectId", a.allowed_action_types AS "allowedActions"
     FROM agent_keys k JOIN agents a ON (a.project_id, a.id) = (k.project_id, k.agent_id)
     WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND a.is_active
     ${lock ? "FOR SHARE OF a, k" : ""}`,
    [keyHash],
  );
  return agent;
}

export async function authenticate(request: Request, pool: Pool, jwtSecret: Uint8Array) {
  const bearer = /^Bearer ([^\s]+)$/i.exec(request.get("authorization") ?? "")?.[1];
  if (!bearer) throw new ApiError(401, "Authentication required");

  if (/^jekro_[A-Za-z0-9_-]{43}$/.test(bearer)) {
    const keyHash = createHash("sha256").update(bearer).digest("hex");
    const agent = await agentForKey(pool, keyHash);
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
    if (subject.success) return { kind: "person", id: subject.data } satisfies Principal;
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

export async function recheckProposalAgent(client: PoolClient, principal: AgentPrincipal, projectId: string) {
  const agent = await agentForKey(client, principal.keyHash, true);
  if (agent?.id !== principal.id || agent.projectId !== projectId || !agent.allowedActions.includes("set_status")) {
    throw new ApiError(403, "Project access denied");
  }
}
