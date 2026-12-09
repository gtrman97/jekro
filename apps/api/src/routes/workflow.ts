import { Router } from "express";
import { DefaultLedgerService, LedgerConflict } from "@jekro/ledger";
import type { JsonValue } from "@jekro/ledger";
import {
  ApproveActionSchema, HistoryCursorSchema, ProposeStatusSchema, ResourceIdSchema,
  SetStatusAction, SetTicketStatusPayloadSchema, UpdateTicketStatusSchema,
} from "@jekro/shared";
import type { ProjectOverview } from "@jekro/shared";
import type { Pool } from "pg";
import { lockTicketVersionForApproval } from "../approval-target.ts";
import { authenticate, canApprove, canUpdateTickets, projectRole, recheckProposalAgent } from "../auth.ts";
import { updateTicketStatus } from "../ticket-status.ts";
import type { Principal } from "../auth.ts";
import { ApiError } from "../middleware/errors.ts";
import { jsonBody } from "../middleware/json.ts";

export interface WorkflowConfig {
  pool: Pool;
  jwtSecret: Uint8Array;
  demoEnabled?: boolean;
}

declare module "express-serve-static-core" {
  interface Locals {
    workflow: { projectId: string; principal: Principal; mayApprove: boolean; mayUpdateTickets: boolean };
  }
}

function resourceId(value: unknown) {
  const id = ResourceIdSchema.safeParse(value);
  if (!id.success) throw new ApiError(404, "Not found");
  return id.data;
}

const scopeDenied = () => new ApiError(403, "Project access denied");
const historyPageSize = 100;

export function workflowRoutes({ pool, jwtSecret, demoEnabled }: WorkflowConfig) {
  if (jwtSecret.byteLength < 32) throw new Error("JEKRO_JWT_SECRET must be at least 32 bytes");

  const ledger = new DefaultLedgerService(
    pool,
    {
      async authorizeApproval(client, actionId, projectId, context) {
        if (context.actorType !== "person" ||
            !canApprove(await projectRole(client, projectId, context.actorId, true))) {
          throw scopeDenied();
        }
        const { rows: [agent] } = await client.query<{ permitted: boolean }>(
          `SELECT a.is_active AND 'set_status' = ANY(a.allowed_action_types) AS permitted
           FROM actions p JOIN agents a ON (a.project_id, a.id) = (p.project_id, p.proposed_by_agent_id)
           WHERE p.project_id = $1 AND p.id = $2 AND p.action_type = 'set_status'
           FOR SHARE OF a`,
          [projectId, actionId],
        );
        if (!agent?.permitted) throw scopeDenied();
      },
    },
    lockTicketVersionForApproval,
    new Map([["set_status", {
      ...SetStatusAction,
      validatePayload: (payload) => SetTicketStatusPayloadSchema.safeParse(payload).success,
      async execute() { throw new Error("Only the worker executes actions"); },
    }]]),
    async () => false,
  );

  const routes = Router();
  const project = Router();
  routes.use("/projects/:projectId", async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    const principal = await authenticate(request, pool, jwtSecret, demoEnabled);
    const projectId = resourceId(request.params.projectId);
    let mayApprove = false;
    let mayUpdateTickets = false;
    if (principal.kind === "agent") {
      if (principal.projectId !== projectId || !principal.allowedActions.includes("set_status")) throw scopeDenied();
    } else {
      if (principal.demoProjectId && principal.demoProjectId !== projectId) throw scopeDenied();
      const role = await projectRole(pool, projectId, principal.id);
      if (!role) throw scopeDenied();
      mayApprove = canApprove(role);
      mayUpdateTickets = canUpdateTickets(role);
    }
    response.locals.workflow = { projectId, principal, mayApprove, mayUpdateTickets };
    next();
  }, project);

  project.get("/", async (_request, response) => {
    const { projectId, principal, mayApprove, mayUpdateTickets } = response.locals.workflow;
    if (principal.kind !== "person") throw scopeDenied();

    // One statement gives the dashboard a consistent snapshot of counts and rows.
    const { rows: [workspace] } = await pool.query<Omit<ProjectOverview, "mayApprove" | "mayUpdateTickets">>(
      `SELECT p.id, p.name,
         (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.title, t.id), '[]') FROM (
           SELECT id, title, status, version FROM tickets WHERE project_id = p.id
           ORDER BY title, id LIMIT 100
         ) t) AS tickets,
         (SELECT coalesce(jsonb_object_agg(status, total), '{}') FROM (
           SELECT status, count(*)::int AS total FROM tickets WHERE project_id = p.id GROUP BY status
         ) s) AS "ticketCounts",
         (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.name, a.id), '[]') FROM (
           SELECT id, name, allowed_action_types AS "allowedActions" FROM agents
           WHERE project_id = p.id AND is_active ORDER BY name, id LIMIT 100
         ) a) AS agents,
         (SELECT count(*)::int FROM actions WHERE project_id = p.id
           AND state = 'proposed' AND expires_at > statement_timestamp()) AS "pendingApprovals"
       FROM projects p WHERE p.id = $1`,
      [projectId],
    );
    if (!workspace) throw new ApiError(404, "Project not found");
    response.json({ ...workspace, mayApprove, mayUpdateTickets });
  });

  project.get("/tickets/:ticketId", async (request, response) => {
    const { projectId } = response.locals.workflow;
    const { rows: [ticket] } = await pool.query(
      `SELECT id, title, status, version FROM tickets WHERE project_id = $1 AND id = $2`,
      [projectId, resourceId(request.params.ticketId)],
    );
    if (!ticket) throw new ApiError(404, "Ticket not found");
    response.json(ticket);
  });

  project.patch("/tickets/:ticketId/status", ...jsonBody, async (request, response) => {
    const { projectId, principal, mayUpdateTickets } = response.locals.workflow;
    if (principal.kind !== "person" || !mayUpdateTickets) throw scopeDenied();
    const ticketId = resourceId(request.params.ticketId);
    const update = UpdateTicketStatusSchema.safeParse(request.body);
    if (!update.success) throw new ApiError(400, "Invalid ticket status update");
    const ticket = await updateTicketStatus(pool, projectId, ticketId, principal, update.data);
    response.json(ticket);
  });

  project.post("/actions", ...jsonBody, async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    if (principal.kind !== "agent") throw scopeDenied();

    const key = request.get("idempotency-key");
    if (!key || !/^[!-~]{1,128}$/.test(key)) throw new ApiError(400, "Invalid Idempotency-Key");
    const proposal = ProposeStatusSchema.safeParse(request.body);
    if (!proposal.success) throw new ApiError(400, "Invalid proposal data");
    const { ticketId, baseVersion, actionType, payload } = proposal.data;

    // Retries reuse the original preview even after the worker changes the ticket.
    const { rows: [ticket] } = await pool.query<{ status: string; version: number; originalPreview: JsonValue | null }>(
      `SELECT t.status, t.version, a.preview AS "originalPreview"
       FROM tickets t LEFT JOIN actions a ON a.project_id = t.project_id AND a.ticket_id = t.id
          AND a.proposed_by_agent_id = $3 AND a.idempotency_key = $4
       WHERE t.project_id = $1 AND t.id = $2`,
      [projectId, ticketId, principal.id, key],
    );
    if (!ticket) throw new ApiError(404, "Ticket not found");
    if (ticket.originalPreview === null && ticket.version !== baseVersion) {
      throw new LedgerConflict("stale_proposal", "Action is stale: target version has changed");
    }
    const preview = ticket.originalPreview ?? { status: { from: ticket.status, to: payload.status } };

    const action = await ledger.proposeAction({
      projectId, agentId: principal.id, idempotencyKey: key, actionType,
      targetId: ticketId, baseVersion, payload, preview,
    }, (client) => recheckProposalAgent(client, principal, projectId, demoEnabled));
    response.location(`/projects/${projectId}/actions/${action.id}`).json(action);
  });

  project.get("/actions/:actionId", async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    const { rows: [action] } = await pool.query(
      `SELECT id, ticket_id AS "ticketId", action_type AS "actionType", proposed_by_agent_id AS "proposerId",
              state AS status, payload, preview, payload_hash AS "payloadHash", base_version AS "baseVersion",
              result, result_version AS "resultVersion", created_at AS "createdAt", expires_at AS "expiresAt"
       FROM actions WHERE project_id = $1 AND id = $2
         AND ($3::boolean OR action_type = 'set_status')`,
      [projectId, resourceId(request.params.actionId), principal.kind === "person"],
    );
    if (!action) throw new ApiError(404, "Action not found");
    response.json(action);
  });

  project.post("/actions/:actionId/approve", ...jsonBody, async (request, response) => {
    const { projectId, principal, mayApprove } = response.locals.workflow;
    if (principal.kind !== "person" || !mayApprove) throw scopeDenied();
    const actionId = resourceId(request.params.actionId);
    const approval = ApproveActionSchema.safeParse(request.body);
    if (!approval.success) throw new ApiError(400, "Invalid approval data");
    const action = await ledger.approveAction(actionId, {
      projectId, actorType: "person", actorId: principal.id, approvedPayloadHash: approval.data.payloadHash,
    });
    response.json(action);
  });

  project.get("/tickets/:ticketId/history", async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    const ticketId = resourceId(request.params.ticketId);
    const after = HistoryCursorSchema.safeParse(request.query.after ?? "0");
    if (!after.success) throw new ApiError(400, "Invalid history cursor");

    const ticket = await pool.query("SELECT id FROM tickets WHERE project_id = $1 AND id = $2", [projectId, ticketId]);
    if (!ticket.rowCount) throw new ApiError(404, "Ticket not found");
    const { rows: events } = await pool.query<{ id: string }>(
      `SELECT e.id::text, e.action_id AS "actionId", e.event_type AS "eventType",
              e.from_state AS "fromState", e.to_state AS "toState",
              e.actor_type AS "actorType", e.actor_id AS "actorId", e.details, e.created_at AS "createdAt",
              CASE WHEN e.event_type = 'action_succeeded' THEN a.result END AS result
       FROM actions a JOIN action_events e ON e.action_id = a.id
       WHERE a.project_id = $1 AND a.ticket_id = $2 AND e.id > $3
         AND ($4::boolean OR a.action_type = 'set_status')
       ORDER BY e.id LIMIT $5`,
      [projectId, ticketId, after.data,
        principal.kind === "person", historyPageSize + 1],
    );
    const page = events.slice(0, historyPageSize);
    response.json({ events: page, nextCursor: events.length > historyPageSize ? page.at(-1)?.id : null });
  });

  return routes;
}
