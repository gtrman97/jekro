import type { Pool } from "pg";

// The exponent is clamped before evaluation, even for unusually large retry budgets.
export const retryDelay = "make_interval(secs => least(60, power(2, least(j.attempts - 1, 6))))";

/** Requeue only the attempt that still owns the job after an execution rollback. */
export async function retryJob(pool: Pool, jobId: string, leaseToken: string): Promise<boolean> {
  const result = await pool.query(
    `WITH retry AS (
       UPDATE jobs j
       SET status = 'pending', lease_token = NULL, lease_expires_at = NULL,
           available_at = clock_timestamp() + ${retryDelay}
       WHERE j.id = $1 AND j.lease_token = $2 AND j.status = 'running'
         AND j.lease_expires_at > clock_timestamp()
       RETURNING j.id, j.action_id, j.attempts, j.max_attempts, j.available_at
     )
     INSERT INTO action_events (action_id, event_type, actor_type, details)
     SELECT action_id, 'job_attempt_failed', 'system',
            jsonb_build_object('job_id', id, 'attempt', attempts, 'max_attempts', max_attempts,
                               'available_at', available_at)
     FROM retry`,
    [jobId, leaseToken],
  );
  return result.rowCount === 1;
}
