import type { Pool } from "pg";

// One consistent service-wide sample. Never group by project, action ID or worker.
export async function reportMetrics(pool: Pool) {
  const { rows: [sample] } = await pool.query(`
    SELECT (SELECT coalesce(jsonb_object_agg(state, total), '{}') FROM (
      SELECT state, count(*) AS total FROM actions GROUP BY state
    ) counts) AS actions_by_state,
    count(*) FILTER (WHERE status='pending')::float8 AS queue_depth,
    count(*) FILTER (WHERE status='running')::float8 AS running,
    count(*) FILTER (WHERE status='running' AND lease_expires_at <= statement_timestamp())::float8 AS expired_leases,
    count(*) FILTER (WHERE status='completed')::float8 AS completed,
    count(*) FILTER (WHERE status='dead_letter')::float8 AS dead_letters,
    coalesce(sum(greatest(attempts - 1, 0)), 0)::float8 AS retries
    FROM jobs`);
  console.log(JSON.stringify({ event: "ledger_metrics", sampled_at: new Date(), ...sample }));
}
