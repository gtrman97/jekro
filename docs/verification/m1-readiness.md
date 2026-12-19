# M1 readiness for December 31, 2026

## Baseline at 0a42c98

Read against PRD §§5–8, architecture §§5–13, roadmap S0–S5 and ADRs
0001–0004 and 0007–0008. ADRs 0005, 0006 and 0009 remain proposed.
Executable configuration uses npm workspaces despite the pnpm reference
in the architecture draft. Reviewed ten open dependency PRs separately
from the M1 work. Node 24, a clean lockfile install, migrations 0001–0013
and disposable PostgreSQL 17 gave 30 passing root tests and 49 passing
integration tests before changes.

| PRD | Initial classification | Evidence |
| --- | --- | --- |
| FR-1 | Partially implemented | JWT verification and demo session restoration only. No registration, password login or me route. |
| FR-2 | Partially implemented | SQL memberships and per-route roles, no project creation or member administration API. |
| FR-3 | Partially implemented | Ticket create, detail, board status and versioned edits. No deletion or assignment. |
| FR-4 | Partially implemented | Project-scoped hashed credentials and active/grant checks. SQL provisioning, no key lifecycle API or proposal throttling. |
| FR-5 | Partially implemented | Shared schemas, previews and worker handlers for status, priority and comment only. |
| FR-6 | Partially implemented | Hash, version, expiry and atomic human approval. Policy tested only in the ledger. No reject transition. |
| FR-7 | Complete and verified for registered effects | PostgreSQL lifecycle, claim, fencing, rollback, recovery, retry and dead-letter suites. |
| FR-8 | Complete and verified for registered effects | Scoped cursor history, append-only events and latest 100 in the ticket view. |
| FR-9 | Partially implemented | Working list, detail and per-ticket review, no project review inbox. |
| FR-10 | Partially implemented | API-local scripted demo prompts, no external assigned-ticket triage runner. |

Health and readiness, worker JSON logs, Compose, development launcher,
demo provisioning and real PostgreSQL CI exist. Endpoint isolation coverage
is partial. Request correlation is incomplete. Tracing, OpenAPI, RLS and
performance evidence are absent. CI status for this change is unverified.

## Implementation order

1. Lock down principal management, credential disclosure, rate limits and project boundaries.
2. Complete the action contracts and transactional decision paths before enabling automatic approval.
3. Run deterministic triage outside the API. Wait for priority execution before proposing strict closure.
4. Verify both principals across endpoints, browser decisions, retries and the complete PostgreSQL workflow.
5. Check startup and release evidence, then assess remaining gaps.

## Review candidate, December 19

**Scenario A works locally. M1 remains incomplete.** The largest functional
gap is ticket deletion. The next change should define how historical events,
assigned tickets, children and outstanding jobs survive deletion, then add
a version-checked Admin/Manager operation and database and browser tests.
Avoid cascading deletion of audit evidence. Human review and green CI remain
release gates for December 31.

| PRD | Final classification | Verified behavior and limits |
| --- | --- | --- |
| FR-1 | Complete and verified locally | Registration, salted scrypt login, one-hour JWT, me, browser reload and sign-out. Local accounts are opt-in outside the dev launcher. |
| FR-2 | Complete and verified for membership and roles | Project creation and listing, transactionally assigned Admin, scoped member changes and listings. Agent and member administration use HTTP. No project rename or delete. |
| FR-3 | Partially implemented | Existing create, read and versioned edit paths verified. A human can assign at creation. Later assignment uses an agent proposal. No ticket deletion. |
| FR-4 | Complete and verified | Admin-only management, grant checks, one-time key response, hashed storage, revocation, deactivation and process-local limits. |
| FR-5 | Complete and verified | All six Class A proposals have validated payloads, server previews, handlers and history. |
| FR-6 | Complete and verified | Policy and reviewer decisions share the hash-bound transition. Rejection records a human decision and creates no job. |
| FR-7 | Complete and verified for Class A | Original idempotency, lease fencing, retry, rollback, expiry, stale and revoked-scope checks passed. New tests include concurrent review and failed policy enqueue. |
| FR-8 | Complete and verified | Scoped event history shows policy version, reviewer and outcome. Ticket UI shows the latest 100 events. |
| FR-9 | Complete and verified in Chromium | Real list and detail, pending review inbox with previews, approval and rejection. |
| FR-10 | Complete and verified | Typed HTTP runner outside the API checks the assignment and grants. The fixed Safari script waits for priority execution before proposing closure. It does no duplicate detection. |

### Security and design decisions

- The baseline lacked managed rotation and proposal throttling. Admins can now
  issue a random 32-byte key, see the raw key once and list only metadata.
  Input checks reject key-shaped strings in JSON and idempotency headers.
  Individual revocation blocks further requests. Removing grants or deactivating
  the agent also blocks queued effects. Deactivation revokes all its keys.
- Assignment uses project foreign keys and locked checks during human creation,
  proposal, approval and execution. Only Admins can grant or change Admin.
  Listings require shared membership. The endpoint matrix exercises 28 project
  operations with no identity, a foreign human and a foreign agent.
- New API projects enable fixed policy `m1-low-risk` v1 for granted comments,
  priority, status and assignment. Existing and seeded projects keep manual
  review to preserve their authority boundaries. Closing and creating a child
  always require a reviewer. Status cannot directly set Done. The ledger accepts
  generic authorization callbacks. The API and worker own ticket rules.
- Strict actions compare versions at approval and execution. Comments and child
  creation tolerate later edits. Pending proposals expire after seven days by
  default. Replays never promote an old proposal. The worker retains transactional
  effect, action, event and fenced job completion.
- API request IDs and action IDs link review to worker outcomes. A test checks
  that logs omit credentials, usernames, ticket text and URL parameters.
  Review database and proxy logging independently.

### Local verification

Node 24.22.3, PostgreSQL 17, Docker Compose and system Chromium were used
with disposable data. See [database setup](../../README.md#database-verification)
and the [repeatable walkthrough](../authenticated-workflow.md#repeatable-triage).

| Command | Result |
| --- | --- |
| `npm ci`, `npm ci --prefer-offline` | Passed. The second install used a clean tracked-files snapshot. |
| `npm run typecheck`, `npm run lint`, `npm test` | Passed, 31 root tests. Type checking builds shared and ledger. |
| `npm run test:dev`, `npm run test:codex` | Passed, 2 launcher and 6 offline tests. |
| `node apps/api/scripts/migrate.mjs`, `DATABASE_URL="$TEST_DATABASE_URL" node apps/api/scripts/migrate.mjs` | Passed through 0016. |
| `npm run test:integration` | 60 passed, 0 skipped. Includes fresh migrations, upgrade through 0013 with a legacy key, repeat, checksum and rollback checks. |
| `JEKRO_BROWSER_WORKER_DATABASE_URL="$DATABASE_URL" npm run test:browser -w @jekro/web` | 10 passed on Chromium with the API, Vite and a real worker. |
| `npm run build -w @jekro/web` | Passed with a 748.86 kB minified JavaScript chunk warning. |
| `npm audit --audit-level=high`, `npm audit --omit=dev --audit-level=moderate` | Both reported zero vulnerabilities. |
| `docker compose config --quiet`, `docker compose -p jekro-m1-hardening -f compose.production.yaml config --quiet` | Both passed. |
| `git diff --check origin/main` and local review of the complete diff | Passed. Checked added lines for credential patterns and paths for accidental build, environment or test artifacts. |

Ran `npm run dev` on the clean snapshot with ports 3116 and 5176 and a new
Compose database. Both `/healthz` and `/readyz` responded through Vite.
Ran `node scripts/triage-demo.mjs "$username"` twice with passwords on stdin.
Approval produced High, Done, v3 and 12 events. Rejection produced High, Open,
v2 and 10 events. Both keys were revoked. The PostgreSQL test also replayed
the same three action IDs and verified one comment and three completed jobs.

For production smoke both demo and account flags were enabled only on the
disposable stack. The local proxy CA was supplied as a BuildKit secret.
Both images built, services became healthy, data survived API and worker
restarts, and all three production browser checks passed.

```bash
docker build --secret id=npm_ca,src="$CODEX_PROXY_CERT" --target runtime -t jekro-runtime:local .
docker build --secret id=npm_ca,src="$CODEX_PROXY_CERT" --target web -t jekro-m1-hardening-web .
docker compose -p jekro-m1-hardening -f compose.production.yaml up --no-build -d --wait --wait-timeout 120
node deploy/smoke.mjs -p jekro-m1-hardening -f compose.production.yaml
JEKRO_BROWSER_URL=http://127.0.0.1:18080 node --test apps/web/integration/agent-workflow.browser.test.mjs
```

### Failures, reruns and unverified checks

- On a copy of 0a42c98 with the new tests, `node --test --test-name-pattern='v1 ' apps/api/integration/m1.integration.test.mjs`
  failed for Admin grants, listing and assignees (404, 404, 400). The baseline
  lacked those operations. These failures establish missing behavior and do
  not reproduce the historical exploits. All three pass in this branch.
- Disk exhaustion interrupted a clean install, a migration test (59/60)
  and Docker startup. After freeing space and separating the jobs, the install,
  all 60 PostgreSQL tests and both Compose launches passed.
- Parsed both workflow YAML files and reviewed their commands. The production
  browser runner could not import the triage helper without host-side shared
  output. Verified the failure and the successful import after adding
  `npm run build -w @jekro/shared` to that job. Browser jobs opt into accounts
  on disposable services.
- GitHub Actions results are unverified. Firefox, WebKit, k6 and public
  deployment checks were not run locally. No measured latency claim.

### Deployment and remaining work

1. Back up, stop writes and drain workers. Run the migration command above.
   0014 assigns IDs to legacy key digests and leaves their prefixes null.
   Allow for a table rewrite and lock. 0015 adds assignment and parent foreign
   keys, the policy flag and assignee check. 0016 adds local users and a
   membership index. Allow time for constraint validation and index creation.
2. Deploy matching API and worker versions before resuming traffic, then the
   web app. Failed migrations roll back. Fix the cause and retry. After new
   action types are accepted, older workers cannot safely process them.
   Preserve the schema, pause dispatch and roll forward. Test any backup
   restore separately before recovery.
3. Keep open registration off shared deployments. Tokens last until expiry
   even after client sign-out. Limits are per process and proxies share a peer
   budget. Review TLS, trusted ingress limits, account recovery and key rotation
   before wider use. Admin tools are API-only.
4. Resolve FR-3 and review the RLS milestone with the maintainer. OpenTelemetry,
   broader metrics, generated OpenAPI and load measurements remain outstanding.
   Review deployment and policy choices, confirm decision record coverage and
   require green CI before considering release. No dependency or ADR status
   changes were made.
