import type { Pool } from "pg";

import { retryDelay } from "./retry-job.js";

export interface ClaimedJob {
  id: string;
  action_id: string;
  project_id: string;
  attempts: number;
  recovered: boolean;
  queue_age_ms: number;
  lease_token: string;
  lease_expires_at: Date;
}

export async function claimNextJob(pool: Pool): Promise<ClaimedJob | null> {
  const result = await pool.query<ClaimedJob>(`
    WITH next_job AS (
      SELECT j.id, a.project_id, (j.status = 'running') AS recovered
      FROM jobs j JOIN actions a ON a.id = j.action_id
      WHERE a.execution_class = 'internal'
        AND a.state = 'approved'
        AND j.available_at <= statement_timestamp()
        AND j.attempts < j.max_attempts
        AND (j.status = 'pending' OR (
          j.status = 'running'
          AND j.lease_expires_at + ${retryDelay} <= statement_timestamp()
        ))
      ORDER BY j.available_at, j.created_at, j.id
      FOR UPDATE OF j SKIP LOCKED
      LIMIT 1
    )
    UPDATE jobs AS j
    SET status = 'running',
        attempts = j.attempts + 1,
        lease_token = gen_random_uuid(),
        lease_expires_at = clock_timestamp() + INTERVAL '60 seconds'
    FROM next_job
    WHERE j.id = next_job.id
    RETURNING j.id, j.action_id, next_job.project_id, j.attempts, next_job.recovered, j.lease_token, j.lease_expires_at,
      extract(epoch FROM statement_timestamp() - j.created_at)::float8 * 1000 AS queue_age_ms
  `);

  return result.rows[0] ?? null;
}
