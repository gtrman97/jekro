import { registerAccountRoutes } from "./accounts.ts";
import { registerMemberRoutes } from "./members.ts";
import { registerAgentRoutes } from "./agents.ts";
import { limitPeer, perMinute } from "../middleware/limits.ts";
import type { RequestHandler } from "express";
import { registerCodingRoutes } from "./coding.ts";
import { Router } from "express";
import { DefaultLedgerService, LedgerConflict } from "@jekro/ledger";
import type { JsonValue } from "@jekro/ledger";
import {
  ApproveActionSchema, HistoryCursorSchema, InternalActionSchema, ProposeInternalActionSchema, ResourceIdSchema,
  CreateTicketSchema, DeleteTicketSchema, EditTicketSchema, TicketSummarySchema, RunDemoAgentSchema, UpdateTicketStatusSchema, internalActions, internalPayloads,
} from "@jekro/shared";
import type { InternalProposal, ProjectOverview } from "@jekro/shared";
import type { Pool, PoolClient } from "pg";
import { lockTicketVersionForApproval } from "../approval-target.ts";
import { authenticate, canApprove, canUpdateTickets, lockDemoSession, projectRole, recheckProposalAgent } from "../auth.ts";
import { findDemoAgent } from "../demo-agent.ts";
import { assigneeExpression, checkAssignee, deleteTicket, ticketColumns, ticketDetail, writeTicket } from "../ticket-write.ts";
import type { Principal } from "../auth.ts";
import { ApiError } from "../middleware/errors.ts";
import { credentialPattern, jsonBody } from "../middleware/json.ts";

export interface WorkflowConfig {
  pool: Pool;
  jwtSecret: Uint8Array;
  demoEnabled?: boolean;
  accountsEnabled?: boolean;
}

declare module "express-serve-static-core" {
  interface Locals {
    actionId?: string;
    workflow: { projectId: string; principal: Principal; mayApprove: boolean; mayUpdateTickets: boolean };
  }
}

function resourceId(value: unknown) {
  const id = ResourceIdSchema.safeParse(value);
  if (!id.success) throw new ApiError(404, "Not found");
  return id.data;
}

const scopeDenied = () => new ApiError(403, "Project access denied");
const proposalColumns = `a.id, a.action_type AS "actionType", a.state AS status, a.payload, a.preview, a.payload_hash AS "payloadHash",
  a.base_version AS "baseVersion", agent.name AS "proposerName",
  to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
  to_char(a.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "expiresAt",
  to_char(a.approved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "approvedAt",
  a.expires_at <= statement_timestamp() AS expired,
  CASE WHEN j.status = 'running' AND j.lease_expires_at <= statement_timestamp()
    THEN 'pending' ELSE j.status END AS "jobStatus"`;
const historyPageSize = 100;
const supportedActions = InternalActionSchema.options;

const policy = { actorId: "m1-low-risk", policyVersion: "1" };
const automatic = new Set(["add_comment", "set_priority", "set_status", "assign_ticket"]);

function previewChange(proposal: InternalProposal, ticket: { status: string; priority: string; assignee?: JsonValue }): JsonValue {
  switch (proposal.actionType) {
    case "set_status": return { status: { from: ticket.status, to: proposal.payload.status } };
    case "set_priority": return { priority: { from: ticket.priority, to: proposal.payload.priority } };
    case "assign_ticket": return { assignee: { from: ticket.assignee ?? null, to: proposal.payload.assignee } };
    case "close_ticket": return { status: { from: ticket.status, to: "done" }, reason: proposal.payload.reason };
    case "create_subticket":
    case "add_comment": return proposal.payload;
  }
}

export function workflowRoutes(config: WorkflowConfig) {
  const { pool, jwtSecret, demoEnabled } = config;
  if (jwtSecret.byteLength < 32) throw new Error("JEKRO_JWT_SECRET must be at least 32 bytes");

  const ledger = new DefaultLedgerService(
    pool,
    {
      async authorizeApproval(client, actionId, projectId, context) {
        if (context.actorType === "person" &&
            !canApprove(await projectRole(client, projectId, context.actorId, true))) {
          throw scopeDenied();
        }
        const { rows: [agent] } = await client.query<{
          permitted: boolean; type: string; automatic: boolean; payload: unknown;
        }>(
          `SELECT a.is_active AND p.action_type = ANY(a.allowed_action_types) AS permitted,
                   p.action_type AS type, pr.m1_auto_approve AS automatic, p.payload
           FROM actions p JOIN agents a ON (a.project_id, a.id) = (p.project_id, p.proposed_by_agent_id)
           JOIN projects pr ON pr.id=p.project_id
           WHERE p.project_id = $1 AND p.id = $2 AND p.action_type = ANY($3::text[])
           FOR SHARE OF a, pr`,
          [projectId, actionId, supportedActions],
        );
        if (!agent?.permitted) throw scopeDenied();
        if (context.actorType === "policy" && (context.actorId !== policy.actorId ||
            context.policyVersion !== policy.policyVersion || !agent.automatic || !automatic.has(agent.type))) {
          throw scopeDenied();
        }
        if (agent.type === "assign_ticket") {
          const assignment = internalPayloads.assign_ticket.safeParse(agent.payload);
          if (!assignment.success) throw scopeDenied();
          await checkAssignee(client, projectId, assignment.data.assignee);
        }
      },
    },
    lockTicketVersionForApproval,
    new Map(supportedActions.map((type) => [type, {
      ...internalActions[type],
      validatePayload: (payload: JsonValue) => internalPayloads[type].safeParse(payload).success,
      async execute() { throw new Error("Only the worker executes actions"); },
    }])),
    async () => false,
  );

  const routes = Router();
  const project = Router();
  registerAccountRoutes(routes, config);
  registerMemberRoutes(project, pool);
  registerCodingRoutes(project, pool);
  registerAgentRoutes(project, pool);
  const agentRequests = perMinute(300);
  const proposals = perMinute(60);
  const limitProposals: RequestHandler = (_request, response, next) => {
    const { principal } = response.locals.workflow;
    proposals(principal.id, response);
    next();
  };
  routes.use("/projects/:projectId", limitPeer(1200), async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    const principal = await authenticate(request, pool, jwtSecret, demoEnabled);
    const projectId = resourceId(request.params.projectId);
    let mayApprove = false;
    let mayUpdateTickets = false;
    if (principal.kind === "agent") {
      agentRequests(principal.id, response);
      if (principal.projectId !== projectId || !supportedActions.some((action) => principal.allowedActions.includes(action))) throw scopeDenied();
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

  project.get("/agent", (_request, response) => {
    const { principal } = response.locals.workflow;
    if (principal.kind !== "agent") throw scopeDenied();
    response.json({ id: principal.id, allowedActions: principal.allowedActions });
  });

  project.get("/", async (_request, response) => {
    const { projectId, principal, mayApprove, mayUpdateTickets } = response.locals.workflow;
    if (principal.kind !== "person") throw scopeDenied();

    // One statement gives the dashboard a consistent snapshot of counts and rows.
    const { rows: [workspace] } = await pool.query<Omit<ProjectOverview, "mayApprove" | "mayUpdateTickets">>(
      `WITH visible_tickets AS (
         SELECT id, title, status, priority, version FROM tickets WHERE deleted_at IS NULL AND project_id = $1
         ORDER BY created_at DESC, id LIMIT 100
       )
       SELECT p.id, p.name,
         (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.title, t.id), '[]') FROM visible_tickets t) AS tickets,
         (SELECT coalesce(jsonb_object_agg(status, total), '{}') FROM (
           SELECT status, count(*)::int AS total FROM tickets WHERE deleted_at IS NULL AND project_id = p.id GROUP BY status
         ) s) AS "ticketCounts",
         (SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.name, a.id), '[]') FROM (
           SELECT id, name, allowed_action_types AS "allowedActions" FROM agents
           WHERE project_id = p.id AND is_active ORDER BY name, id LIMIT 100
         ) a) AS agents,
         (SELECT count(*)::int FROM actions a
           JOIN tickets t ON (t.project_id, t.id) = (a.project_id, a.ticket_id)
           WHERE t.deleted_at IS NULL AND a.project_id = p.id AND a.state = 'proposed'
             AND a.expires_at > statement_timestamp() AND (a.staleness_rule = 'none' OR a.base_version = t.version)) AS "pendingApprovals",
         (SELECT coalesce(jsonb_agg(t.id ORDER BY t.id), '[]') FROM visible_tickets t WHERE EXISTS (
           SELECT FROM actions WHERE project_id = p.id AND ticket_id = t.id
             AND state = 'proposed' AND expires_at > statement_timestamp() AND (staleness_rule = 'none' OR base_version = t.version)
         )) AS "pendingTicketIds",
         (SELECT max(approved_at) FROM actions WHERE project_id = p.id
           AND state IN ('approved', 'executing')) AS "lastInFlightApprovalAt"
       FROM projects p WHERE p.id = $1`,
      [projectId],
    );
    if (!workspace) throw new ApiError(404, "Project not found");
    response.json({ ...workspace, mayApprove, mayUpdateTickets });
  });

  project.get("/tickets/:ticketId", async (request, response) => {
    const { projectId } = response.locals.workflow;
    const { rows: [ticket] } = await pool.query(
      `SELECT ${ticketColumns} FROM tickets WHERE deleted_at IS NULL AND project_id = $1 AND id = $2`,
      [projectId, resourceId(request.params.ticketId)],
    );
    if (!ticket) throw new ApiError(404, "Ticket not found");
    response.json(ticketDetail(ticket));
  });

  project.post("/tickets", ...jsonBody, async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    if (principal.kind !== "person") throw scopeDenied();
    const input = CreateTicketSchema.safeParse(request.body);
    if (!input.success) throw new ApiError(400, "Invalid ticket data");
    response.status(201).json(await writeTicket(pool, projectId, principal, { create: input.data }));
  });

  project.delete("/tickets/:ticketId", ...jsonBody, async (request, response) => {
    const { projectId, principal, mayApprove } = response.locals.workflow;
    if (principal.kind !== "person" || !mayApprove) throw scopeDenied();
    const input = DeleteTicketSchema.safeParse(request.body);
    if (!input.success) throw new ApiError(400, "Invalid ticket version");
    await deleteTicket(pool, projectId, principal, resourceId(request.params.ticketId), input.data.expectedVersion);
    response.sendStatus(204);
  });

  project.put("/tickets/:ticketId", ...jsonBody, async (request, response) => {
    const { projectId, principal, mayUpdateTickets } = response.locals.workflow;
    if (principal.kind !== "person" || !mayUpdateTickets) throw scopeDenied();
    const ticketId = resourceId(request.params.ticketId);
    const input = EditTicketSchema.safeParse(request.body);
    if (!input.success) throw new ApiError(400, "Invalid ticket update");
    response.json(await writeTicket(pool, projectId, principal, { ticketId, update: input.data }));
  });

  project.patch("/tickets/:ticketId/status", ...jsonBody, async (request, response) => {
    const { projectId, principal, mayUpdateTickets } = response.locals.workflow;
    if (principal.kind !== "person" || !mayUpdateTickets) throw scopeDenied();
    const ticketId = resourceId(request.params.ticketId);
    const update = UpdateTicketStatusSchema.safeParse(request.body);
    if (!update.success) throw new ApiError(400, "Invalid ticket status update");
    const ticket = await writeTicket(pool, projectId, principal, { ticketId, update: update.data });
    response.json(TicketSummarySchema.parse(ticket));
  });

  project.get("/tickets/:ticketId/agent-workflow", async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    if (principal.kind !== "person") throw scopeDenied();
    const ticketId = resourceId(request.params.ticketId);
    const { rows: [workflow] } = await pool.query(
      `SELECT jsonb_strip_nulls(jsonb_build_object('id', t.id, 'title', t.title, 'status', t.status, 'priority', t.priority, 'version', t.version,
                'description', t.description, 'acceptanceCriteria', t.acceptance_criteria,
                'assignee', ${assigneeExpression}, 'parentId', t.parent_id)) AS ticket,
              (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p."createdAt" DESC, p.id DESC), '[]') FROM (
                SELECT ${proposalColumns}
                FROM actions a JOIN agents agent ON (agent.project_id, agent.id) = (a.project_id, a.proposed_by_agent_id)
                LEFT JOIN jobs j ON j.action_id = a.id
                WHERE a.project_id = t.project_id AND a.ticket_id = t.id AND a.action_type = ANY($3::text[])
                ORDER BY a.created_at DESC, a.id DESC LIMIT 10
              ) p) AS proposals
       FROM tickets t WHERE t.deleted_at IS NULL AND t.project_id = $1 AND t.id = $2`,
      [projectId, ticketId, supportedActions],
    );
    if (!workflow) throw new ApiError(404, "Ticket not found");
    const agent = demoEnabled && principal.demoProjectId === projectId
      ? await findDemoAgent(pool, projectId) : undefined;
    response.json({ ...workflow, agent: agent ?? null });
  });

  project.post("/tickets/:ticketId/run-demo-agent", limitProposals, ...jsonBody, async (request, response) => {
    if (!demoEnabled) throw new ApiError(404, "Not found");
    const { projectId, principal, mayApprove } = response.locals.workflow;
    if (principal.kind !== "person" || principal.demoProjectId !== projectId || !mayApprove) throw scopeDenied();
    const ticketId = resourceId(request.params.ticketId);
    const input = RunDemoAgentSchema.safeParse(request.body);
    if (!input.success) throw new ApiError(400, "Invalid ticket version");
    const { expectedVersion: baseVersion, actionType } = input.data;
    const agent = await findDemoAgent(pool, projectId, false, actionType);
    if (!agent) throw scopeDenied();

    const target = { ticketId, baseVersion };
    const proposal: InternalProposal = actionType === "set_status"
      ? { ...target, actionType, payload: { status: "in_progress" } }
      : actionType === "set_priority"
        ? { ...target, actionType, payload: { priority: "high" } }
        : { ...target, actionType, payload: {
          body: "Triage checklist: confirm the impact, gather reproduction details, and identify the next owner.",
        } };
    const keyPrefix = actionType === "set_status" ? "demo-status" : `demo-${actionType}`;
    const action = await ledger.proposeAction({
      projectId, agentId: agent.id, idempotencyKey: `${keyPrefix}:${ticketId}:${baseVersion}`,
      targetId: ticketId, baseVersion, actionType, payload: proposal.payload,
      preview: previewChange(proposal, { status: "open", priority: "normal" }),
    }, async (client) => {
      await lockDemoSession(client, principal, projectId);
      if (!canApprove(await projectRole(client, projectId, principal.id, true)) ||
          (await findDemoAgent(client, projectId, true, actionType))?.id !== agent.id) throw scopeDenied();
      const { rows: [ticket] } = await client.query<{ status: string; priority: string; version: number }>(
        "SELECT status, priority, version FROM tickets WHERE deleted_at IS NULL AND project_id = $1 AND id = $2 FOR UPDATE",
        [projectId, ticketId],
      );
      if (!ticket) throw new ApiError(404, "Ticket not found");
      // Leave old-version retries to the ledger, which checks the original hash and base version.
      if (ticket.version === baseVersion) {
        if (actionType === "set_status" && ticket.status !== "open") {
          throw new ApiError(409, "The scripted agent can only propose status changes on an Open ticket.");
        }
        if (actionType === "set_priority" && (ticket.status !== "in_progress" || ticket.priority !== "normal")) {
          throw new ApiError(409, "The scripted agent can raise Normal priority on an In Progress ticket.");
        }
      }
      await lockDemoSession(client, principal, projectId);
    });
    response.locals.actionId = action.id;
    response.location(`/projects/${projectId}/actions/${action.id}`).json(action);
  });

  project.post("/actions", limitProposals, ...jsonBody, async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    if (principal.kind !== "agent") throw scopeDenied();

    const key = request.get("idempotency-key");
    if (!key || credentialPattern.test(key) || !/^[!-~]{1,128}$/.test(key)) throw new ApiError(400, "Invalid Idempotency-Key");
    const proposal = ProposeInternalActionSchema.safeParse(request.body);
    if (!proposal.success) throw new ApiError(400, "Invalid proposal data");
    const { ticketId, baseVersion, actionType, payload } = proposal.data;
    if (!principal.allowedActions.includes(actionType)) throw scopeDenied();

    // Retries reuse the original preview even after the worker changes the ticket.
    const { rows: [ticket] } = await pool.query<{
      status: string; priority: string; version: number; assignee: JsonValue; automatic: boolean;
      originalPreview: JsonValue | null;
    }>(
      `SELECT t.status, t.priority, t.version, ${assigneeExpression} AS assignee,
              p.m1_auto_approve AS automatic, a.preview AS "originalPreview"
       FROM tickets t JOIN projects p ON p.id=t.project_id LEFT JOIN actions a ON a.project_id = t.project_id AND a.ticket_id = t.id
          AND a.proposed_by_agent_id = $3 AND a.idempotency_key = $4
       WHERE t.project_id = $1 AND t.id = $2 AND (t.deleted_at IS NULL OR a.id IS NOT NULL)`,
      [projectId, ticketId, principal.id, key],
    );
    if (!ticket) throw new ApiError(404, "Ticket not found");
    if (ticket.originalPreview === null && ticket.version !== baseVersion) {
      throw new LedgerConflict("stale_proposal", "Action is stale: target version has changed");
    }
    const preview = ticket.originalPreview ?? previewChange(proposal.data, ticket);

    const action = await ledger.proposeAction({
      projectId, agentId: principal.id, idempotencyKey: key, actionType,
      targetId: ticketId, baseVersion, payload, preview,
    }, async (client) => {
      await recheckProposalAgent(client, principal, projectId, actionType, demoEnabled);
      if (!ticket.originalPreview && proposal.data.actionType === "assign_ticket") {
        await checkAssignee(client, projectId, proposal.data.payload.assignee);
      }
    }, ticket.automatic && automatic.has(actionType) ? policy : undefined);
    response.locals.actionId = action.id;
    response.location(`/projects/${projectId}/actions/${action.id}`).json(action);
  });

  project.get("/actions", async (request, response) => {
    const { projectId, principal, mayApprove } = response.locals.workflow;
    if (principal.kind !== "person" || !mayApprove) throw scopeDenied();
    if (request.query.state !== "proposed") throw new ApiError(400, "Expected state=proposed");
    const after = request.query.after === undefined ? null : resourceId(request.query.after);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT ${proposalColumns}, t.id AS "ticketId", t.title AS "ticketTitle"
       FROM actions a JOIN tickets t ON (t.project_id,t.id)=(a.project_id,a.ticket_id)
       JOIN agents agent ON (agent.project_id,agent.id)=(a.project_id,a.proposed_by_agent_id)
       LEFT JOIN jobs j ON j.action_id=a.id
       WHERE t.deleted_at IS NULL AND a.project_id=$1 AND a.state='proposed' AND a.expires_at > statement_timestamp()
         AND (a.staleness_rule='none' OR (a.staleness_rule='strict' AND a.base_version=t.version))
         AND a.action_type=ANY($2::text[]) AND ($3::uuid IS NULL OR a.id>$3)
       ORDER BY a.id LIMIT 51`, [projectId, supportedActions, after],
    );
    response.json({ proposals: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49]?.id : null });
  });

  project.get("/actions/:actionId", async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    const { rows: [action] } = await pool.query(
      `SELECT id, ticket_id AS "ticketId", action_type AS "actionType", proposed_by_agent_id AS "proposerId",
              state AS status, payload, preview, payload_hash AS "payloadHash", base_version AS "baseVersion",
              result, result_version AS "resultVersion", created_at AS "createdAt", expires_at AS "expiresAt"
       FROM actions WHERE project_id = $1 AND id = $2
         AND ($3::text[] IS NULL OR action_type = ANY($3::text[]))`,
      [projectId, resourceId(request.params.actionId), principal.kind === "agent" ? supportedActions.filter((type) => principal.allowedActions.includes(type)) : null],
    );
    if (!action) throw new ApiError(404, "Action not found");
    response.json(action);
  });

  for (const decision of ["approve", "reject"]) {
    project.post(`/actions/:actionId/${decision}`, ...jsonBody, async (request, response) => {
      const { projectId, principal, mayApprove } = response.locals.workflow;
      if (principal.kind !== "person" || !mayApprove) throw scopeDenied();
      const actionId = resourceId(request.params.actionId);
      response.locals.actionId = actionId;
      const approval = ApproveActionSchema.safeParse(request.body);
      if (!approval.success) throw new ApiError(400, "Invalid approval data");
      const context = {
        projectId, actorType: "person" as const, actorId: principal.id, approvedPayloadHash: approval.data.payloadHash,
      };
      const session = principal.demoProjectId
        ? (client: PoolClient) => lockDemoSession(client, principal, projectId) : undefined;
      const action = decision === "approve"
        ? await ledger.approveAction(actionId, context, session)
        : await ledger.rejectAction(actionId, context, session);
      response.json(action);
    });
  }

  project.get("/tickets/:ticketId/history", async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    const ticketId = resourceId(request.params.ticketId);
    const recent = request.query.recent === "true";
    if (recent && request.query.after !== undefined) throw new ApiError(400, "Invalid history cursor");
    const after = HistoryCursorSchema.safeParse(request.query.after ?? "0");
    if (!after.success) throw new ApiError(400, "Invalid history cursor");

    // A human deletion is separate from the cursor over agent action events.
    const { rows: [ticket] } = await pool.query(
      `SELECT deleted_at AS "createdAt", deleted_by AS "actorId", version, deleted_assignee AS assignee
       FROM tickets WHERE project_id = $1 AND id = $2`, [projectId, ticketId]);
    if (!ticket) throw new ApiError(404, "Ticket not found");
    const deletion = ticket.createdAt && principal.kind === "person" ? ticket : undefined;
    const { rows: events } = await pool.query<{ id: string }>(
      `SELECT e.id::text, e.action_id AS "actionId", e.event_type AS "eventType",
              e.from_state AS "fromState", e.to_state AS "toState",
              e.actor_type AS "actorType", e.actor_id AS "actorId", e.details, e.created_at AS "createdAt",
              a.action_type AS "actionType",
              CASE WHEN demo.reviewer_id::text = e.actor_id AND e.actor_type = 'person' THEN 'Demo reviewer'
                   ELSE agent.name END AS "actorName",
              CASE WHEN e.event_type = 'action_succeeded' THEN a.result END AS result
       FROM actions a JOIN action_events e ON e.action_id = a.id
       LEFT JOIN agents agent ON agent.project_id = a.project_id AND agent.id::text = e.actor_id AND e.actor_type = 'agent'
       LEFT JOIN demo_workspaces demo ON demo.project_id = a.project_id
       WHERE a.project_id = $1 AND a.ticket_id = $2 AND e.id > $3
         AND ($4::text[] IS NULL OR a.action_type = ANY($4::text[]))
       ORDER BY e.id ${recent ? "DESC" : "ASC"} LIMIT $5`,
      [projectId, ticketId, after.data,
        principal.kind === "agent" ? supportedActions.filter((type) => principal.allowedActions.includes(type)) : null, historyPageSize + 1],
    );
    const page = events.slice(0, historyPageSize);
    if (recent) {
      response.json({ deletion, events: page, hasMore: events.length > historyPageSize });
      return;
    }
    response.json({ deletion, events: page, nextCursor: events.length > historyPageSize ? page.at(-1)?.id : null });
  });

  return routes;
}
