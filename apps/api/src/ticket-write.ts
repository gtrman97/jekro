import type { CreateTicket, EditTicket, TicketDetail, UpdateTicketStatus } from "@jekro/shared";
import { InternalActionSchema } from "@jekro/shared";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "@jekro/ledger";
import { canApprove, canUpdateTickets, lockDemoSession, projectRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { ApiError } from "./middleware/errors.ts";

export const assigneeExpression = `CASE
  WHEN assigned_user_id IS NOT NULL THEN jsonb_build_object('kind','user','id',assigned_user_id)
  WHEN assigned_agent_id IS NOT NULL THEN jsonb_build_object('kind','agent','id',assigned_agent_id)
END`;
export const ticketColumns = `id, title, status, priority, version, description, acceptance_criteria AS "acceptanceCriteria",
  ${assigneeExpression} AS assignee, parent_id AS "parentId"`;

// Keep the existing JSON shape for unassigned, top-level tickets.
export function ticketDetail({ assignee, parentId, ...fields }: TicketDetail): TicketDetail {
  return { ...fields, ...(assignee && { assignee }), ...(parentId && { parentId }) };
}

export async function checkAssignee(client: PoolClient, project: string, assignee: NonNullable<CreateTicket["assignee"]>) {
  const { rows: [row] } = await client.query<{ allowed: boolean }>(
    "SELECT lock_ticket_assignee($1,$2,$3,$4) AS allowed",
    [project, assignee.kind, assignee.id, InternalActionSchema.options],
  );
  if (!row?.allowed) throw new ApiError(403, "Invalid project assignee");
}

export async function writeTicket(
  pool: Pool,
  projectId: string,
  principal: Extract<Principal, { kind: "person" }>,
  command: { create: CreateTicket } | { ticketId: string; update: UpdateTicketStatus | EditTicket },
): Promise<TicketDetail> {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query("BEGIN");
    if (principal.demoProjectId) await lockDemoSession(client, principal, projectId);
    const role = await projectRole(client, projectId, principal.id, true);
    if (!canUpdateTickets(role) && !("create" in command && role === "submitter")) {
      throw new ApiError(403, "Project access denied");
    }

    let ticket: TicketDetail;
    if ("create" in command) {
      const { title, description = "", acceptanceCriteria = "", priority = "normal", status = "open" } = command.create;
      const { assignee } = command.create;
      if (assignee && (!canUpdateTickets(role) || principal.demoProjectId)) {
        throw new ApiError(403, "Project access denied");
      }
      if (assignee) await checkAssignee(client, projectId, assignee);
      const { rows: [created] } = await client.query<TicketDetail>(
        `INSERT INTO tickets (project_id, title, description, acceptance_criteria, priority, status,
           assigned_user_id, assigned_agent_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${ticketColumns}`,
        [projectId, title, description, acceptanceCriteria, priority, status,
          assignee?.kind === "user" ? assignee.id : null, assignee?.kind === "agent" ? assignee.id : null],
      );
      if (!created) throw new Error("Ticket was not inserted");
      ticket = created;
    } else {
      const { ticketId, update } = command;
      // Coordinate with approval and Class A execution, including for no-op edits.
      const { rows: [current] } = await client.query<TicketDetail>(
        `SELECT ${ticketColumns} FROM tickets WHERE project_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [projectId, ticketId],
      );
      if (!current) throw new ApiError(404, "Ticket not found");
      if (current.version !== update.expectedVersion) {
        throw new ApiError(409, "This ticket changed. Review its latest version before trying again.");
      }
      const assignment = "assignee" in update ? update.assignee : undefined;
      if (assignment !== undefined && principal.demoProjectId) throw new ApiError(403, "Project access denied");
      if (assignment) await checkAssignee(client, projectId, assignment);
      const assignee = assignment === undefined ? current.assignee : assignment;
      const { title, description, acceptanceCriteria, priority } = "title" in update ? update : current;
      const { rows: [changed] } = await client.query<TicketDetail>(
        `UPDATE tickets SET title = $3, description = $4, acceptance_criteria = $5,
             priority = $6, status = $7, assigned_user_id = $8, assigned_agent_id = $9, version = version + 1
         WHERE project_id = $1 AND id = $2
           AND (title, description, acceptance_criteria, priority, status, assigned_user_id, assigned_agent_id)
               IS DISTINCT FROM ($3, $4, $5, $6, $7, $8, $9)
         RETURNING ${ticketColumns}`,
        [projectId, ticketId, title, description, acceptanceCriteria, priority, update.status,
          assignee?.kind === "user" ? assignee.id : null, assignee?.kind === "agent" ? assignee.id : null],
      );
      ticket = changed ?? current;
    }
    await client.query("COMMIT");
    return ticketDetail(ticket);
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
}

export async function deleteTicket(
  pool: Pool, projectId: string, principal: Extract<Principal, { kind: "person" }>,
  ticketId: string, expectedVersion: number,
) {
  await withTransaction(pool, async (client) => {
    if (principal.demoProjectId) await lockDemoSession(client, principal, projectId);
    if (!canApprove(await projectRole(client, projectId, principal.id, true))) {
      throw new ApiError(403, "Project access denied");
    }
    const { rows: [current] } = await client.query<{ version: number }>(
      "SELECT version FROM tickets WHERE project_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE",
      [projectId, ticketId],
    );
    if (!current) throw new ApiError(404, "Ticket not found");
    if (current.version !== expectedVersion) throw new ApiError(409, "Ticket changed. Review the latest version.");

    // Child creation locks this same parent. Read a fresh snapshot after acquiring the lock.
    const children = await client.query(
      "SELECT FROM tickets WHERE project_id=$1 AND parent_id=$2 AND deleted_at IS NULL LIMIT 1",
      [projectId, ticketId],
    );
    if (children.rowCount) throw new ApiError(409, "Delete child tickets first, including completed children.");
    await client.query(
      `UPDATE tickets SET deleted_at=statement_timestamp(), deleted_by=$3, version=version+1,
          deleted_assignee=${assigneeExpression}, assigned_user_id=NULL, assigned_agent_id=NULL
       WHERE project_id=$1 AND id=$2`, [projectId, ticketId, principal.id],
    );
  });
}
