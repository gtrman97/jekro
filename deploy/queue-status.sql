BEGIN READ ONLY;
SET LOCAL statement_timeout = '3s';
SELECT count(*) FILTER (WHERE j.status = 'pending') AS pending,
       count(*) FILTER (WHERE j.status = 'running') AS running,
       count(*) FILTER (WHERE j.status = 'completed' AND a.state = 'succeeded') AS succeeded,
       count(*) FILTER (WHERE a.state = 'failed') AS failed,
       count(*) FILTER (WHERE j.status = 'pending' AND j.attempts > 0) AS pending_retries,
       count(*) FILTER (WHERE j.status = 'dead_letter') AS dead_letter,
       count(*) FILTER (WHERE a.state IN ('needs_review', 'outcome_unknown')) AS unresolved,
       count(*) FILTER (WHERE j.status = 'running' AND j.lease_expires_at <= statement_timestamp()) AS expired_leases,
       statement_timestamp() - min(j.created_at) FILTER (WHERE j.status = 'pending') AS oldest_pending_age
FROM jobs j JOIN actions a ON a.id = j.action_id;
COMMIT;
