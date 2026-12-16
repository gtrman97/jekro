# M1 approval workflow verification

Verified on 2026-12-16 UTC against baseline `a1300dce89c15df7931f099c510e68e508592de6` (PR #30).
The implementation under test was `de03487`. Follow-up coverage changes only tests and documentation.
Linux, Node 24.22.3, PostgreSQL 17.12 in disposable Docker databases,
Compose 2.40.3 and Playwright Core with system Chromium 156.

## Assessment

The human-reviewed Class A path is ready for maintainer review. The suite
exercises all three registered actions. M1 still lacks a human rejection
transition and production policy evaluation. A successful Class A operation
commits the effect, action result, audit and job completion together in
PostgreSQL. A worker may run code again after a rollback.

The reference points were PRD FR-6 and FR-9, architecture §§6–7, the
roadmap thin slice, ADRs 0004, 0007 and 0008, and the authenticated, demo
and production guides. Reviewed the merged changes for approval and worker
(#3, #4), API (#5), browser and operations (#12, #13), triage and ticket
edits (#25, #28), and coding snapshots (#29, #30).

## Evidence

| Requirement | Classification | Observed behavior and test location |
| --- | --- | --- |
| Human review and execution | Verified | `apps/web/integration/agent-workflow.browser.test.mjs` enters an authenticated demo workspace. Open → In Progress leaves the ticket at Open v1 through queuing. A second click while approval is blocked sends no additional request. The submitted hash equals the proposal response. Worker completion produces In Progress v2, matching the board and history after reload. |
| Priority and comments | Verified | The browser approves status in light mode, then switches to dark mode for priority and comment approval. Dark mode persists across reload. The browser shows normal → high, then High v3. An earlier comment survives that edit and appears once after reload. `apps/api/integration/workflow.integration.test.mjs` checks persisted previews, rows, result data, rollback and duplicate comment delivery. Appending leaves the version intact. |
| Authorization and isolation | Verified | The API suite exercises Admin and Manager, denies Developer, Submitter and agent approval, checks other projects and foreign IDs on action, ticket and history routes, and rejects spoofed fields, missing grants and revoked keys. Key revocation blocks new calls. Deactivation or loss of agent scope blocks queued effects. |
| Binding and expiry | Verified | Ledger lifecycle tests check wrong and reused hashes for different changes, tampering, both approver types, database-time expiry and unknown rules. The hash covers canonical type, target, payload and preview. Identical changes can share a hash. Each approval targets a specific action and records its own event. |
| Concurrency and atomic approval | Verified | Concurrent exact submissions resolve to one ID. Changed inputs conflict. Racing Admin and Manager requests return 200 and 409 with one winning actor, matching hash and pending job. A deferred audit exception returns 500 and leaves only the proposal, no approval timestamp or job. Retry works. The ledger also rolls back a conflicting enqueue. |
| Strict version checks | Verified | Competing human edits have one winner. An earlier strict proposal gets 409. A change after approval yields `failed` with `stale_proposal`, preserving the edit at v2. A fresh review advances to v3. Chromium shows the failed priority change and history explanation. The PR #30 snapshot warning only describes an older coding artifact and does not govern ledger execution. |
| Production persistence | Verified | Compose smoke confirmed the completed job and ticket after restarting API and worker. Chromium also passed the workflow against the built web image. |
| Recovery and fencing | Verified | `apps/worker/integration/class-a.integration.test.mjs` covers competing claims, expired and superseded tokens, duplicate completion, deferred audit rollback, retry, bounded backoff, one dead letter with `needs_review`, SIGKILL recovery and graceful drain. A simulated lost result after a real commit leaves one successful audit sequence, one attempt and v2. |
| Expiry feedback | Verified | In the worker-controlled browser test, expire the isolated demo proposal in PostgreSQL and attempt approval. The API returns 409 with `proposal_expired`. Reload shows Expired and the expiry event, with no approval control or job and no ticket change. |
| Rejection | Partial | A live job token cannot execute a seeded rejected, proposed or expired action. There is no human reject endpoint or control. The fixture tests the execution guard only. |
| Shared policy transition | Verified | The ledger lifecycle suite uses the same approval method for people and policies, requires a rule version and checks the recorded identity, version and staleness. An explicitly denied rule identity and a mismatched hash both leave the proposal pending with no approval event or job. |
| Automatic policy selection | Not implemented | The production API authorizer accepts people only. Neither proposal route evaluates a rule list. All three actions still require review. |
| Complete approvals screen | Partial | Review is available per ticket. Dashboard counts and board indicators do not provide the full pending-diff inbox described by FR-9. |
| Physical connection loss during COMMIT | Not tested | The deterministic tests cover a deferred database error and loss of the result after commit. They do not sever the database connection mid-commit. |

## Defects and corrections

Three regression cases failed before the ledger fix. A stored base version
could be advanced to match an edited ticket. A replacement preview and
recomputed hash could pass review. A queued action could run under a different
active agent after the original was deactivated. These cases require corrupted
persisted rows. No public API path to rewrite those fields was observed.

The ledger now checks the first append-only `action_proposed` event against
the locked action at approval and execution. It compares proposer, hash,
base version and staleness rule. Missing or inconsistent evidence fails closed.
Older incomplete rows may require reproposal. This relies on the integrity
of the event store and does not provide independent tamper verification.

Running browser and integration checks concurrently exposed two failed
claim/fencing assertions and a browser timeout. Legacy ledger tests were
claiming jobs from the application database. Approval, claim and fencing
fixtures now require the local `jekro_test` database. Keep the integration
suite serial because the fixtures share tables.

Production Compose reproduced `EACCES` opening the migration script when
the checkout used mode 0600. The runtime image now ensures its packaged
code and migrations are readable and directories traversable. It retains
root ownership and the unprivileged runtime user.
The web health probe returned 403 when wget inherited a proxy for loopback.
The same readiness URL returned 200 directly. The probe now disables proxy
use for that local request only.

## Follow-up

Add an authorized reject transition that records the reviewer and never
enqueues work. Then implement the fixed low-risk policy list at proposal
time using the existing ledger transition. Require a versioned rule identity,
exercise denied grants and stale inputs, and preserve explicit human review
for actions outside the list. Keep the demo behavior explicit.

## Validation and reproduction

Baseline was 30 root tests and 42 integration tests. Final results were
30 root tests, 49 integration tests twice (including migration upgrade,
repeat and failure checks), 2 development checks, 6 offline SDK checks and
8 Chromium tests. Type checking, lint, both Compose configurations, the
production web build, both npm audits and whitespace checks passed. Vite warned about the
existing main bundle exceeding 500 kB. Firefox and WebKit run in CI.

Start with Node 24 and `npm ci`. Follow the [database setup](../../README.md)
using disposable local PostgreSQL 17 databases only. Set `DATABASE_URL`,
`TEST_DATABASE_URL` and `MIGRATION_DATABASE_URL` to point at `jekro`,
`jekro_test` and `jekro_migration_test` respectively. Tests truncate data.

```sh
node apps/api/scripts/migrate.mjs
DATABASE_URL="$TEST_DATABASE_URL" node apps/api/scripts/migrate.mjs
npm run typecheck
npm run lint
npm test
npm run test:integration
npm run test:dev
npm run test:codex
npm run build -w @jekro/web
docker compose config --quiet
git diff --check
```

For the queued-state test, use a fresh migrated browser database as
`DATABASE_URL`. Set `JEKRO_DEMO_ENABLED=true` and generate a temporary
`JEKRO_JWT_SECRET` with `openssl rand -hex 32`. Start the API and Vite in
separate terminals. Let Playwright start the worker. Set
`JEKRO_CHROMIUM_PATH` if using system Chromium.

```sh
node apps/api/src/index.ts
npm run dev -w @jekro/web -- --host 127.0.0.1
JEKRO_BROWSER_WORKER_DATABASE_URL="$DATABASE_URL" npm run test:browser -w @jekro/web
```

For production, use a fresh project name and independent temporary secrets
as in the [production guide](../production.md). The local registry proxy
required the documented `npm_ca` BuildKit secret for the image builds.
The final run used the built images with `--no-build`, project `jekro-m1-verify`
and port 8081 after tearing down the first stack to free disk space.

```sh
docker compose -p jekro-m1-check -f compose.production.yaml config --quiet
docker compose -p jekro-m1-check -f compose.production.yaml up --build -d --wait --wait-timeout 120
node deploy/smoke.mjs -p jekro-m1-check -f compose.production.yaml
JEKRO_BROWSER_URL=http://127.0.0.1:8080 node --test apps/web/integration/agent-workflow.browser.test.mjs
```
