import {
  claimNextJob, deadLetterExhaustedJobs, DefaultLedgerService, retryJob,
} from "@jekro/ledger";
import type { ActionDefinition } from "@jekro/ledger";
import { internalActions, internalPayloads } from "@jekro/shared";
import type { Pool } from "pg";

export const setStatus: ActionDefinition = {
  ...internalActions.set_status,
  validatePayload: (payload) => internalPayloads.set_status.safeParse(payload).success,
  async execute(client, { projectId, targetId, payload }) {
    const { status } = internalPayloads.set_status.parse(payload);
    const { rows: [ticket] } = await client.query<{ status: string; version: number }>(
      `UPDATE tickets SET status = $3, version = version + 1
       WHERE project_id = $1 AND id = $2 RETURNING status, version`,
      [projectId, targetId, status],
    );
    if (!ticket) throw new Error("Execution target not found");
    return { result: { status: ticket.status }, resultVersion: ticket.version };
  },
};

const setPriority: ActionDefinition = {
  ...internalActions.set_priority,
  validatePayload: (payload) => internalPayloads.set_priority.safeParse(payload).success,
  async execute(client, { projectId, targetId, payload }) {
    const { priority } = internalPayloads.set_priority.parse(payload);
    const { rows: [ticket] } = await client.query<{ priority: string; version: number }>(
      `UPDATE tickets SET priority = $3, version = version + 1
       WHERE project_id = $1 AND id = $2 RETURNING priority, version`,
      [projectId, targetId, priority],
    );
    if (!ticket) throw new Error("Execution target not found");
    return { result: { priority: ticket.priority }, resultVersion: ticket.version };
  },
};

const addComment: ActionDefinition = {
  ...internalActions.add_comment,
  validatePayload: (payload) => internalPayloads.add_comment.safeParse(payload).success,
  async execute(client, { id, projectId, targetId, payload }) {
    const { body } = internalPayloads.add_comment.parse(payload);
    await client.query(
      "INSERT INTO ticket_comments (action_id, project_id, ticket_id, body) VALUES ($1, $2, $3, $4)",
      [id, projectId, targetId, body],
    );
    return { result: { commentId: id, body } };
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
    new Map([["set_status", setStatus], ["set_priority", setPriority], ["add_comment", addComment]]),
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

export async function runJob(pool: Pool, ledger: DefaultLedgerService, workerId = "in-process"): Promise<boolean> {
  const deadLetters = await deadLetterExhaustedJobs(pool);
  if (deadLetters) console.log(JSON.stringify({ event: "jobs_dead_lettered", worker_id: workerId, count: deadLetters }));
  const job = await claimNextJob(pool);
  if (!job) return false;

  const context = { worker_id: workerId, project_id: job.project_id, action_id: job.action_id,
    job_id: job.id, attempt: job.attempts, recovered_lease: job.recovered };
  const started = performance.now();
  console.log(JSON.stringify({ event: "job_claimed", ...context }));
  try {
    const action = await ledger.executeAction(job.project_id, job.id, job.lease_token);
    console.log(JSON.stringify({ event: "job_finished", ...context,
      result: action.status, duration_ms: Math.round(performance.now() - started) }));
  } catch {
    // A lost response from COMMIT may mean the effect already committed.
    // Requeueing still needs the current lease, which a committed job cleared.
    console.error(JSON.stringify({ event: "execution_interrupted", ...context,
      duration_ms: Math.round(performance.now() - started) }));
    const requeued = await retryJob(pool, job.id, job.lease_token);
    console.log(JSON.stringify({ event: "job_retry_checked", ...context, requeued }));
  }
  return true;
}
