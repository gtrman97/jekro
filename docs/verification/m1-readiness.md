# M1 readiness for December 31, 2026

## Release candidate assessment, December 20, 2026

**Conditionally ready for human review. Hold release sign-off.** The ten
M1 functional requirements have local evidence. Outstanding gates include
green CI, maintainer decisions on isolation and retention, and acceptance
of the performance and historical regression evidence below. This section
supersedes prior readiness conclusions. The older reports remain below
for comparison.

Base `origin/main` was `c85c03dcd17b67a33252be688ad49b6be03c9347`.
GitHub reported both #35 and #36 merged. Both heads are ancestors of the
base. The implementation reviewed spans `072315b` through `223eca9` on
`feat/m1-release-candidate`. At baseline nine requirements were implemented.
FR-3 lacked deletion and human reassignment. Tracing, lifecycle metrics,
OpenAPI and measured performance were also missing.

### Functional acceptance

| PRD | Local result | Evidence and scope |
| --- | --- | --- |
| FR-1 | Passed | Registration, login, JWT restoration after reload and restart, sign-out and rate limits. |
| FR-2 | Passed | Project creation, member roles, Admin grants and scoped listings. Project rename and deletion in the architecture sketch are outside this membership check. |
| FR-3 | Passed | Versioned create, edit, status and priority, assign, reassign, unassign and soft delete. Checked stale requests, concurrent writes, child protection, history retention and blocked jobs. |
| FR-4 | Passed | Project agent, scoped grants, hashed credentials, one-time issuance, revocation and deactivation. Administration uses HTTP. |
| FR-5 | Passed | Six validated Class A proposals, previews and scoped reads. |
| FR-6 | Passed | Policy and human decisions bind the hash, check expiry and reject changed proposals. New projects use fixed low-risk policy v1. Legacy and demo workspaces retain manual review. |
| FR-7 | Passed for Class A | Atomic effect and result, retry, fencing, dead letters, restart and replay. No external guarantees. |
| FR-8 | Passed | Scoped per-ticket events, reviewers, policy versions and outcomes. The latest 100 appear on active tickets. Deleted ticket history remains available by ID through the API. |
| FR-9 | Passed in Chromium | Account and demo workflows, project list, board, detail, editing and pending review with diff and decisions. |
| FR-10 | Passed | Typed HTTP triage runner verifies the assignment and grants, waits for effects and proposes closure. The duplicate suggestion is scripted. |

### Changes and operational review

- `072315b` implements [the ticket lifecycle](../authenticated-workflow.md#assignment-and-soft-deletion).
  [Proposed ADR-0010](../adr/0010-ticket-deletion.md) records the reasoning.
  Deletion consumes one version, preserves the previous assignee on the
  immutable ticket and releases the live assignment. All undeleted children
  block it, even Done children. A second DELETE returns 404. The user-facing
  editor lists up to 100 members and up to 100 overview agents.
- Human deletion metadata is separate from paged agent events. Proposals
  disappear from review, remain subject to expiry and cannot be approved.
  Queued effects fail with `target_missing` when deletion wins. Non-strict
  actions still tolerate unrelated edits. Demo cleanup retains deletion
  records, so operators must account for higher retained workspace counts.
- `855fb59` adds [opt-in telemetry](../production.md#local-telemetry) using
  the OpenTelemetry API and trace SDK in the ledger. The lockfile adds five
  packages. The API and worker share persisted trace context without a
  collector. Service logs record request and execution times, retries,
  lease recovery and dead letters. Worker samples scan actions and jobs.
  Validate that cost before enabling them on a large database.
- `05e00ca` adds a repeatable restart check. `8a51b4c` adds a local OpenAPI
  3.1 generator covering 42 operations on 32 paths. Shared Zod models supply
  request and response schemas. Route mapping and additional response shapes
  are maintained manually. Integration requests check the source models.
  Runtime rules still enforce refinements and authorization. Generated JSON
  is a build artifact. The legacy unscoped ticket POST still returns 501 for
  a valid request. Error envelopes and pagination differ from the design
  draft as described in [architecture §8](../architecture.md#8-api-surface-m1).
- `223eca9` adds the [k6 workload and measurements](m1-performance.md).
  Fifty virtual users completed 150 iterations in 3.91 seconds with 767
  requests, 196 requests/s and no HTTP failures. Ticket p95 in milliseconds
  was 187.85 for overview, 143.84 for detail, 155.64 for status updates and
  **304.99 for creation**. Creation missed the provisional 200 ms target.
  All 50 approved jobs succeeded. Worker execution p95 was 59.65 ms and
  queue age p95 was 1,659.80 ms. This short, shared-machine burst does
  not establish production performance.

### Verification record

Node 24.22.3, npm workspaces, disposable PostgreSQL 17.12 and system Chromium.
The checks below ran locally. No public deployment or production data.

| Command or check | Observed result |
| --- | --- |
| `npm ci --prefer-offline --no-audit`, `npm run typecheck`, `npm run lint` | Passed. The final lockfile installed 305 packages. |
| `npm test`, `npm run test:dev`, `npm run test:codex` | 31 root, 2 launcher and 6 offline checks passed. |
| `node apps/api/scripts/migrate.mjs` with each disposable DATABASE_URL | Fresh through 0018, upgrade from 0016, repeat and checksum verification passed. Integration coverage includes prior assignments, legacy keys and failed migration rollback. |
| `npm run test:integration` | 63 passed, zero skipped. Includes 29 project operations under missing and foreign credentials, all three v1 regressions, telemetry redaction and contract checks. |
| `npm run build -w @jekro/web`, `npm run openapi` | Passed. Vite warned about a 752.01 kB minified chunk. Python jsonschema checked all 42 generated component schemas against draft 2020-12. |
| `npm audit --audit-level=high`, `npm audit --omit=dev --audit-level=moderate` | Both reported zero vulnerabilities. |
| `COMPOSE_PROJECT_NAME=rcjekro PORT=3116 JEKRO_WEB_PORT=5176 npm run dev` | After clean dependency install, the launcher reused isolated Compose Postgres. Health, readiness, auth and demo returned 200 through Vite. Docker builds also installed from the lockfile in clean image stages. |
| `JEKRO_CHROMIUM_PATH=/usr/bin/chromium JEKRO_BROWSER_WORKER_DATABASE_URL="$DATABASE_URL" npm run test:browser -w @jekro/web` | 10 passed, zero skipped on a single clean rerun with the API, Vite and real worker. |
| `node scripts/accept-m1.mjs` with loopback `jekro_acceptance` | Passed both decisions, API and worker restart, replay, trace correlation and queue metrics. |
| `docker compose config --quiet` and `docker compose -p jekrorc -f compose.production.yaml config --quiet` | Passed. |
| Production commands below | Both images built, smoke passed with restart, 3/3 Chromium scenarios passed. Disposable stack stopped after checks. |
| `git diff --check origin/main` | Passed. Reviewed tracked changes and scanned additions for credentials and accidental artifacts. |

Production checks used temporary generated secrets, port 18080 and enabled
accounts, demo and telemetry only for the isolated run.

```sh
docker build --secret id=npm_ca,src="$CODEX_PROXY_CERT" --target runtime -t jekro-runtime:local .
docker build --secret id=npm_ca,src="$CODEX_PROXY_CERT" --target web -t jekrorc-web .
docker compose -p jekrorc -f compose.production.yaml up --no-build -d --wait --wait-timeout 120
node deploy/smoke.mjs -p jekrorc -f compose.production.yaml
JEKRO_CHROMIUM_PATH=/usr/bin/chromium JEKRO_BROWSER_URL=http://127.0.0.1:18080 node --test apps/web/integration/agent-workflow.browser.test.mjs
```

**Acceptance observations.** These are scripted browser and HTTP runs
against real processes. Human hands-on acceptance is outstanding. From a
new account, project and assignment, both triage runs recorded the two
expected policy approvals. Approving closure produced Done, High, version 3
and 12 events. Rejecting produced Open, High, version 2 and 10 events.
The original token still worked after both services restarted. Replaying
returned the same three action IDs and unchanged ticket and event data per
run. The browser also created a separate ticket assigned to the account,
reassigned it to the agent, cancelled deletion, then confirmed and reloaded.

**Failures and limits.** On the baseline the new FR-3 tests saw 400 for
an unsupported assignee edit and 404 for missing deletion. Both tests now
pass. An initial Vite binary path was incorrect and two local test launches
overlapped during recovery. The final browser run used one launcher.
The SDK peer range excluded API 1.10.0. The lockfile uses compatible API
1.9.0 and the current trace package, without a peer override. Firefox and
WebKit were unavailable locally. Their download hosts were outside the
environment allowlist. Check the CI browser matrix. No separate fresh
clone was installed. The earlier v1 red tests demonstrated missing routes,
so evidence of reproducing all historical defects remains incomplete.

### Migration, recovery and release gates

1. Back up and verify restore separately. Pause API writes and workers.
   Apply `node apps/api/scripts/migrate.mjs` under the existing migration
   lock. 0017 adds nullable deletion fields, a check, immutability trigger
   and active-child index. Plan for table locks, validation and index build.
   0018 adds a nullable trace parent to actions. Existing tickets stay live
   and earlier actions need no trace backfill. Retain the 0014–0016 notes
   below for older installations.
2. Deploy matching worker, API and web versions. Check readiness, heartbeat,
   queue counts and both review paths before reopening writes. Failed DDL
   rolls back. Correct the cause and retry. After deletion, older services
   could expose deleted tickets or append comments. Keep the schema, pause
   dispatch and roll forward. A restore drill was not performed.
3. Keep open registration off shared systems. Scope checks remain application
   enforced. The PRD calls for RLS and architecture §5 leaves timing open.
   No RLS policy, new hosting platform, M2 or M3 functionality was added.

- [x] Verify all ten functional paths, migrations, local checks and production smoke.
- [ ] Require green GitHub Actions for the final head and independent human review.
- [ ] Confirm deletion and demo retention semantics, policy defaults and ADR coverage.
      ADRs 0005, 0006, 0009 and 0010 remain proposed.
- [ ] Decide whether RLS blocks M1 or has an explicitly approved later milestone.
- [ ] Review the v1 evidence gap, HTTP design differences and the creation p95 miss.
      Repeat the load check on the target laptop before setting a release budget.
- [ ] Perform maintainer acceptance and sign off separately before release.

## Replacement review of [PR #35](https://github.com/gtrman97/jekro/pull/35)

**Hold merge for CI and human review. M1 is incomplete.** This branch includes
all eight commits through `4af85a6` on `0a42c98`. The December 19 sections below
are the original implementation record. These results are from a separate run.

### Findings and scope

- FR-8 and ADR-0007. The ledger recorded the policy version, but parsing recent
  history discarded it. A Chromium assertion on the original code found zero
  versioned approvals instead of two. The shared schema now preserves the
  optional field and history displays it beside the policy ID. Older events
  without it still parse. The UI also omitted the resulting status of completed
  changes. Browser assertions now check both the version and In Progress result.
  No event rewrite, new migration, dependency or policy change was needed.
- Reviewed the project checks, six action contracts, preview and hash binding,
  review transaction, worker execution and migrations 0014–0016 against
  PRD FR-1–10, architecture §§5–7 and the roadmap. Keep the rollout and
  recovery steps below. In particular, review automatic grants on new projects
  and the lock window for existing key rows before deployment.
- FR-3 remains open. Agree on how deletion preserves events, children and
  pending work before implementing version-checked Admin/Manager deletion.
  Also confirm the RLS schedule and ADR coverage with the maintainer.
  The three v1 regression tests pass. The original baseline failures showed
  missing operations, so they do not prove reproduction of the v1 bugs.

### Independent verification

Node 24.22.3, isolated PostgreSQL 17 databases and system Chromium.
Registered an account, logged in, created projects and assigned tickets,
then used the HTTP triage helper with a real worker. Both runs recorded
two policy approvals for the comment and priority. After restarting the API
and worker with the same database and signing secret, the original JWT still
read identical ticket details and every event in the same order.

| Human decision | Ticket after restart | History |
| --- | --- | --- |
| Approve closure | Done, High, version 3 | 12 events ending in successful execution |
| Reject closure | Open, High, version 2 | 10 events ending in rejection |

| Check | Result |
| --- | --- |
| `npm ci --prefer-offline --no-audit`, `npm run typecheck`, `npm run lint` | Passed with a writable temporary npm cache. |
| `npm test`, `npm run test:dev`, `npm run test:codex` | 31, 2 and 6 passed. |
| `node apps/api/scripts/migrate.mjs`, `npm run test:integration` | Through 0016, 60 passed with no skips. Includes upgrade, repeat, checksum, rollback, concurrent reviews and replay without duplicate effects. |
| `npm run build -w @jekro/web` | Passed with a 749.09 kB minified JS chunk warning. |
| `npm audit --audit-level=high`, `npm audit --omit=dev --audit-level=moderate` | Both reported zero vulnerabilities. |
| `docker compose config --quiet`, `docker compose -p review35prod -f compose.production.yaml config --quiet` | Both passed. |
| Runtime and web Docker builds using the secret mount below, `node deploy/smoke.mjs -p review35prod -f compose.production.yaml` | Passed including API and worker restart. Production Chromium workflow command below passed 3/3 on port 18080. |
| `npm run test:browser -w @jekro/web` with worker database and system Chromium | 10 passed, none skipped, including both new assertions. |
| `npm run dev` with a dedicated database and ports 3116/5176 | Passed after stopping the other Vite instance. Both health and readiness returned 200 through Vite. |

A second scratch install exhausted disk space, interrupting two browser tests
and production startup. Discarded that partial install, started the existing
Compose containers in dependency order and reran the checks above. The
separate clean snapshot launch was not verified in this run. Playwright
downloads for Firefox and WebKit returned HTTP 403. Neither engine ran.
GitHub Actions remains unverified. Require green CI and maintainer review
before merging this replacement. Do not mark the milestone complete.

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
