import {
  claimNextJob, deadLetterExhaustedJobs, DefaultLedgerService, retryJob,
} from "@jekro/ledger";
import type { ActionDefinition } from "@jekro/ledger";
import { TicketStatusSchema } from "@jekro/shared";
import type { Pool } from "pg";

export const setStatus: ActionDefinition = {
  staleness: "strict",
  effectClass: "reversible",
  async execute(client, { projectId, targetId, payload }) {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Invalid set_status payload");
    }
    const status = TicketStatusSchema.exclude(["done"]).parse(payload.status);
    const { rows: [ticket] } = await client.query<{ status: string; version: number }>(
      `UPDATE tickets SET status = $3, version = version + 1
       WHERE project_id = $1 AND id = $2 RETURNING status, version`,
      [projectId, targetId, status],
    );
    if (!ticket) throw new Error("Execution target not found");
    return { result: { status: ticket.status }, resultVersion: ticket.version };
  },
};

export function createWorkerLedger(pool: Pool): DefaultLedgerService {
  return new DefaultLedgerService(
    pool,
    { async authorizeApproval() { throw new Error("The worker cannot approve actions"); } },
    async (client, projectId, targetId) => {
      const { rows: [ticket] } = await client.query<{ version: number }>(
        "SELECT version FROM tickets WHERE project_id = $1 AND id = $2 FOR UPDATE",
        [projectId, targetId],
      );
      return ticket?.version;
    },
    new Map([["set_status", setStatus]]),
    async (client, { projectId, agentId, actionType }) => {
      const { rows: [agent] } = await client.query<{ permitted: boolean }>(
        `SELECT $3 = ANY(allowed_action_types) AS permitted
         FROM agents WHERE project_id = $1 AND id = $2 FOR SHARE`,
        [projectId, agentId, actionType],
      );
      return agent?.permitted === true;
    },
  );
}

export async function runJob(pool: Pool, ledger: DefaultLedgerService): Promise<boolean> {
  await deadLetterExhaustedJobs(pool);
  const job = await claimNextJob(pool);
  if (!job) return false;

  try {
    await ledger.executeAction(job.project_id, job.id, job.lease_token);
  } catch {
    // A lost response from COMMIT may mean the effect already committed.
    // Requeueing still needs the current lease, which a committed job cleared.
    console.error(JSON.stringify({ event: "execution_interrupted", action_id: job.action_id, attempt: job.attempts }));
    await retryJob(pool, job.id, job.lease_token);
  }
  return true;
}
