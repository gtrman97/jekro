
import type { Pool } from "pg";
import { withTransaction } from "./transaction.js";

interface ExhaustedJob {
  id: string;
  action_id: string;
  attempts: number;
  max_attempts: number;
}

export async function deadLetterExhaustedJobs(
  pool: Pool
): Promise<number> {
  return withTransaction(pool, async (client) => {
    // 1. Find exhausted jobs and mark them dead-letter.
    const result = await client.query<ExhaustedJob>(`
      WITH exhausted AS (
        SELECT j.id
        FROM jobs j JOIN actions a ON a.id = j.action_id
        WHERE a.execution_class = 'internal'
          AND j.attempts >= j.max_attempts
          AND (j.status = 'pending' OR (
            j.status = 'running' AND j.lease_expires_at <= statement_timestamp()
          ))
        ORDER BY j.available_at, j.created_at, j.id
        LIMIT 100
        FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE jobs j
      SET status = 'dead_letter', lease_token = NULL, lease_expires_at = NULL
      FROM exhausted
      WHERE j.id = exhausted.id
      RETURNING j.id, j.action_id, j.attempts, j.max_attempts
    `);

    // 2. Update the action and its audit history.
    for (const job of result.rows) {
      const actionResult = await client.query<{
        state: string;
      }>(
        `SELECT state
         FROM actions
         WHERE id = $1
         FOR UPDATE`,
        [job.action_id]
      );

      const previousState = actionResult.rows[0]?.state;

      if (
        previousState !== "approved" &&
        previousState !== "executing"
      ) {
        throw new Error(
          `Cannot dead-letter action in state: ${previousState}`
        );
      }

      await client.query(
        `UPDATE actions
         SET state = 'needs_review'
         WHERE id = $1`,
        [job.action_id]
      );

      await client.query(
        `INSERT INTO action_events (
          action_id,
          event_type,
          from_state,
          to_state,
          actor_type,
          details
        )
        VALUES (
          $1,
          'job_dead_lettered',
          $2,
          'needs_review',
          'system',
          $3::jsonb
        )`,
        [
          job.action_id,
          previousState,
          JSON.stringify({
            job_id: job.id,
            attempts: job.attempts,
            max_attempts: job.max_attempts,
            reason: "retry_budget_exhausted",
          }),
        ]
      );
    }

    return result.rowCount ?? 0;
  });
}
