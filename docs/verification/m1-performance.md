# M1 local performance baseline

The first 50-user burst missed the PRD's provisional 200 ms p95 ticket
target for creation. Listing, reading and updating met it in this run.
The figures describe one short run on a shared Cloud computer with a
two-CPU quota and 8 GiB memory limit. They cannot predict production
capacity or establish sustained throughput.

## Reproduce

Use a **new disposable** local database named `jekro_load` on PostgreSQL 17.
Start from the [development setup](../../README.md). Use an unused loopback
port 3119, Node 24.22.3, k6 1.4.2 and an idle machine. Run from the root
after `npm ci`. Run no other workers against this database.

```sh
export DATABASE_URL=postgresql://jekro:jekro_dev_password@127.0.0.1:5435/jekro_load
export PORT=3119 HOST=127.0.0.1 JEKRO_ACCOUNTS_ENABLED=true JEKRO_TELEMETRY=true
export JEKRO_JWT_SECRET="$(openssl rand -hex 32)"
npm run typecheck
node apps/api/scripts/migrate.mjs
node apps/api/src/index.ts > api.log &
api=$!
node apps/worker/src/index.ts > worker.log &
worker=$!
trap 'kill "$api" "$worker"' EXIT
curl -fsS --retry 10 --retry-delay 1 --retry-connrefused http://127.0.0.1:3119/readyz
JEKRO_DISPOSABLE=true k6 run --no-usage-report --summary-trend-stats 'avg,med,p(95),max' scripts/m1-load.js
```

The script creates a random account, project and scoped agent, and revokes
its key during teardown. Discard the test database after inspection.
Each of 50 virtual users runs three iterations against a single API,
shared project and one worker. Each iteration creates a ticket, lists via
project overview, reads detail and moves the ticket to In Progress.
The first iteration also proposes closure, approves the exact hash and
polls at one-second intervals. Rate limits remain enabled. Use a fresh
process or wait for the rate-limit window before repeating.

## Results on 8a51b4c

PostgreSQL 17.12 in local Docker, direct loopback HTTP with telemetry,
no warmup, web proxy or WAN. The measured run took about 3.91 seconds
including setup and teardown. All 817 checks passed across 150 iterations,
767 HTTP requests (196.02/s, zero HTTP failures) and 50 successful jobs.

| Operation | Samples | Median ms | p95 ms | Max ms |
| --- | ---: | ---: | ---: | ---: |
| Ticket create | 150 | 124.65 | 304.99 | 347.55 |
| Overview with latest 100 tickets | 150 | 117.66 | 187.85 | 221.10 |
| Ticket read | 150 | 96.90 | 143.84 | 154.53 |
| Status update | 150 | 121.10 | 155.64 | 188.77 |
| Proposal | 50 | 200.32 | 229.25 | 239.04 |
| Approval | 50 | 198.37 | 214.78 | 229.78 |
| Enqueue to claim | 50 | 824.50 | 1659.80 | 1766 |
| Worker execution | 50 | 12 | 59.65 | 87 |

The first six rows use k6 response timings. For the last two, take
`queue_age_ms` from `job_claimed` and `duration_ms` from `job_finished`
in worker.log. Compute p95 by linear interpolation over the sorted samples
at index 0.95 × (n − 1). The one-second worker polling interval contributes
to idle queue latency. These are service times and queue ages, independent
of when the client observed completion. Repeat warm and cold runs over
a longer interval on the intended laptop before deciding on changes.
