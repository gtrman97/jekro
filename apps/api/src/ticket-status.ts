import type { TicketSummary, UpdateTicketStatus } from "@jekro/shared";
import type { Pool } from "pg";
import { canUpdateTickets, projectRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { ApiError } from "./middleware/errors.ts";

export async function updateTicketStatus(
  pool: Pool,
  projectId: string,
  ticketId: string,
  principal: Extract<Principal, { kind: "person" }>,
  update: UpdateTicketStatus,
): Promise<TicketSummary> {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query("BEGIN");
    if (principal.demoProjectId) {
      if (principal.demoProjectId !== projectId) throw new ApiError(403, "Project access denied");

      // Follow cleanup's project-first lock order and reset's workspace-before-membership order.
      const project = await client.query("SELECT id FROM projects WHERE id = $1 FOR KEY SHARE", [projectId]);
      const session = await client.query(
        `SELECT 1 FROM demo_workspaces WHERE project_id = $1 AND reviewer_id = $2
           AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR SHARE`,
        [projectId, principal.id],
      );
      if (!project.rowCount || !session.rowCount) throw new ApiError(401, "Demo session expired");
    }
    if (!canUpdateTickets(await projectRole(client, projectId, principal.id, true))) {
      throw new ApiError(403, "Project access denied");
    }

    // Approval and Class A execution coordinate with this operation through the ticket row.
    const { rows: [current] } = await client.query<TicketSummary>(
      "SELECT id, title, status, version FROM tickets WHERE project_id = $1 AND id = $2 FOR UPDATE",
      [projectId, ticketId],
    );
    if (!current) throw new ApiError(404, "Ticket not found");
    if (current.version !== update.expectedVersion) {
      throw new ApiError(409, "This ticket changed. Review its latest status before trying again.");
    }
    let ticket = current;
    if (current.status !== update.status) {
      const { rows: [changed] } = await client.query<TicketSummary>(
        `UPDATE tickets SET status = $3, version = version + 1
         WHERE project_id = $1 AND id = $2 RETURNING id, title, status, version`,
        [projectId, ticketId, update.status],
      );
      if (!changed) throw new Error("Locked ticket was not updated");
      ticket = changed;
    }
    await client.query("COMMIT");
    return ticket;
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
