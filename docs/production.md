# Production deployment

Use Docker Engine with Compose v2 on a host with persistent disk and a TLS
reverse proxy. Use a dedicated demo database. Copy `.env.production.example` to
`.env.production`. Generate each secret independently with
`openssl rand -hex 32`, use a hex database password for URL compatibility,
restrict file access with `chmod 600 .env.production`, and enable demo sessions
only when intended.

```sh
docker compose --env-file .env.production -p jekro-production -f compose.production.yaml config --quiet
docker compose --env-file .env.production -p jekro-production -f compose.production.yaml up --build -d --wait
curl -fsS http://127.0.0.1:8080/api/healthz
curl -fsS http://127.0.0.1:8080/api/readyz
```

Use the same Compose flags for `ps -a`, `logs migrate api worker web`, and
`down`. The migration service applies versioned SQL under a PostgreSQL advisory
lock before the API and worker start. A successful migration container exits
with code zero. The API reports 503 when its database check fails. The worker
health check requires a recent successful polling loop, including while idle.
Each worker has a separate heartbeat file in its container and reports its ID,
lease recovery, job outcomes, and retry decisions in JSON logs. Use Compose
health output or external monitoring for stale heartbeats. Compose health
status alone does not restart an unhealthy process.

Nginx serves the compiled frontend, rewrites the API prefix, and falls back
to the SPA for browser routes. It publishes only to loopback. Terminate TLS
at an ingress on the host and proxy the entire origin, including `/api/`, to
that loopback address. Redirect HTTP to HTTPS and enable HSTS at the ingress
after confirming HTTPS. Configure ingress per-client limits for demo creation,
reset, and write traffic using the ingress's trusted client address. The
application does not use forwarded address headers. Keep API and database
ports private. The production CSP permits the build's hashed appearance
script and allows inline styles for Material UI.

Keep `JEKRO_ACCOUNTS_ENABLED=false` on shared deployments. Setting it to true
opens local registration and login, including to anonymous visitors, and is
intended for isolated acceptance runs. The API emits request IDs and, for
proposal and decision requests, action IDs for correlation with worker logs.
It omits URLs, bodies and authorization headers. Do not put secrets in URLs.
Check ingress and database logging separately.

Run the operator-only queue report from the repository root:

```sh
docker compose --env-file .env.production -p jekro-production -f compose.production.yaml \
  exec -T postgres psql -X -v ON_ERROR_STOP=1 -U jekro -d jekro < deploy/queue-status.sql
```

The report aggregates stored job history under a statement timeout. It has
no public HTTP route. Monitor queue age and expired leases, and investigate
dead letters using action events. Review query costs before polling at high
frequency on a large deployment.

For an automated smoke test against a disposable local deployment with demo
sessions enabled, run:

```sh
node deploy/smoke.mjs --env-file .env.production -p jekro-production -f compose.production.yaml
```

The script creates a workspace, approves a proposal, waits for the worker,
restarts API and worker, verifies persisted state, and resets the demo. Set
`JEKRO_HTTP_PORT` for the script if the deployment uses a port other than 8080.
Builds behind an npm TLS inspection proxy can supply the trusted PEM bundle
as the optional BuildKit secret `npm_ca`.

For a manual workflow smoke test, open the frontend, select **Try Demo**, open a
ticket in **Open**, then use **Run Agent** and **Approve proposal**. Verify
the worker changes the status and increments the version. Reload the ticket,
then restart API and worker and verify the same version and action history.
Check the board, Overview and reset behavior. See the [browser demo guide](browser-demo.md)
for stale proposals and appearance checks.

Use `pg_dump -Fc` before updates and protect backup files with the same access
controls as the database. Verify restores with `pg_restore` into a fresh,
isolated database and run readiness and workflow checks against it. Retain the
previous image and configuration. For a single-host update, quiesce incoming
traffic, back up, stop the services with `down`, and rebuild and start the new
revision. Normal shutdown preserves the named volume. Avoid `down -v` on
deployments with data. Roll the binaries back only when they are compatible
with the applied schema. Otherwise restore the tested backup into a new
volume and account for writes made after the backup.

The demo has a global provisioning limit and separate active and storage
caps. Protected demo ledger history is retained indefinitely under the
append-only rule. Sustained usage can exhaust the storage cap. Monitor that
limit and plan for a reviewed retention or archival policy before prolonged
public exposure. The ingress configuration and rate limits depend on the
hosting environment. This configuration assumes a single Docker host and
does not provide database failover.

GitHub reported that dependency review is unavailable with the repository's
current settings. Once the maintainer enables the dependency graph and
confirms availability, set the Actions repository variable
`JEKRO_DEPENDENCY_REVIEW=true` to enable the pull request dependency review
job. CI always runs npm audits independently of that job. The audits fail at
high severity for all dependencies and at moderate severity for production
dependencies.

## Local telemetry

Set `JEKRO_TELEMETRY=true` for both processes, for example
`JEKRO_TELEMETRY=true npm run dev`, or export it before starting production
Compose. It defaults off. Apply migration 0018 even when disabled. It adds
one nullable W3C trace parent to each action, generated by the ledger and
updated on review. There is no inbound trace header, payload capture, network
exporter or new public metrics endpoint. Treat operational logs as private.

1. Run [triage](authenticated-workflow.md#repeatable-triage) and approve closure.
   Inspect API and worker stdout or run
   `docker compose -p jekro-production -f compose.production.yaml --env-file .env.production logs --no-log-prefix api worker`.
2. Find the `api_request` matching the response's `X-Request-Id`. Use
   `action_id` to find the OpenTelemetry `action_span` records. Expect
   `action.propose`, `action.approve` and `action.execute` with a shared
   `trace_id` and linked parent/span IDs. Rejection ends at `action.reject`.
   Policy approval and proposal commit together. Spans cover ledger work
   through commit, excluding initial lookup and lock time. A preexisting
   action with no trace starts a new trace. Early denials and idempotent
   lookups can have just the request log.
3. Compare request and `job_finished` duration_ms with `job_claimed`
   queue_age_ms (time since enqueue, including backoff). Inspect
   `execution_interrupted`, `job_retry_checked`, `jobs_dead_lettered`
   and `needs_review` before manual intervention. A completed job may
   represent a failed action. Check the action history for the cause.
4. Each worker samples `ledger_metrics` about every 15 seconds. Queue depth
   counts all pending jobs, including delayed retries. Running includes
   expired leases. Counts by state, completed jobs, dead letters and attempts
   beyond the first are database-wide snapshots. Do not sum replicas.
   This query scans actions and jobs. Keep it off for large installations
   until measured. A sampling failure emits `metrics_failed` without
   blocking polling. Use the SQL report above for operator checks.

Use `npm run test:integration` with the isolated databases to verify tracing,
redaction, queue transitions and ledger invariants. Keep IDs in logs and spans
only. Aggregate durations by operation or outcome.
