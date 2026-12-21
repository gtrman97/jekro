# jekro
An AI-native issue tracker where people and AI agents work tickets side by side, with a built-in ledger that records, approves, and safely executes every agent action.

## M1 workflow

With Node 24, npm and Docker Compose v2, run `npm ci && npm run dev`
and open http://127.0.0.1:5173. Use an isolated development database.
**Try Demo** opens a temporary seeded project with manual approvals.
For the full [scripted triage walkthrough](docs/authenticated-workflow.md#repeatable-triage),
create a local account, run the helper and inspect the proposed closure in
**Approvals**. See the [M1 readiness report](docs/verification/m1-readiness.md)
for verification evidence and remaining gaps.

```mermaid
flowchart LR
  Browser -->|JWT| API
  Triage[Scripted triage] -->|Scoped key| API
  API --> Ledger
  Ledger --> DB[(PostgreSQL)]
  Worker --> Ledger
  Worker -->|Fenced Class A jobs| DB
```

## Browser demo

[Start the browser demo](docs/browser-demo.md) to explore a private engineering
workspace with persisted tickets, agent grants, and approval counts.
See [simulated coding executions](docs/coding-executions.md) to dispatch a snapshot and inspect a proposed diff.

## API reference and operations

Run `npm run openapi` from the root after installing dependencies. Open
`packages/shared/dist/openapi.json` in an OpenAPI 3.1 viewer. This local
artifact uses the shared Zod schemas and a route table in
`packages/shared/scripts/openapi.mjs`. Keep that table in sync with Express.
The M1 integration suite checks its models against live responses. Runtime
authorization, refinements and transactional checks still apply.

See [human ticket operations](docs/authenticated-workflow.md#human-ticket-writes)
and [local telemetry](docs/production.md#local-telemetry). For an independent
restart check, create an empty loopback database named `jekro_acceptance`,
set `DATABASE_URL` to it, and run `npm run typecheck`,
`node apps/api/scripts/migrate.mjs` and `node scripts/accept-m1.mjs`.
It launches its own API on port 3118 (override with `PORT`) and worker,
uses disposable credentials and retains test records for inspection.

## API development

Build the workspace dependencies with `npm run build:packages`, then start
the Express API with `npm start -w @jekro/api`. Set `DATABASE_URL` and
`JEKRO_JWT_SECRET` as described in the
[authenticated workflow guide](docs/authenticated-workflow.md). It listens on
`127.0.0.1:3000`. `GET /health` reports process liveness, and
`HEAD /health` reports the same status with an empty response body. Express
matches routes by pathname regardless of query parameters, path case, or a
trailing slash. It also answers `OPTIONS` for known routes.

`POST /tickets` expects `Content-Type: application/json` and accepts bodies
up to 100 KiB. Missing or unsupported media types return 415, and oversized
JSON bodies return 413. Malformed JSON returns 400 with `Invalid JSON request`.
JSON that fails validation against `@jekro/shared` returns 400 with
`Invalid ticket data`. This legacy unscoped route returns 501 for valid input.
Use [project-scoped ticket writes](docs/authenticated-workflow.md#human-ticket-writes)
to create and edit tickets. API errors use the JSON `{ "error": "…" }` envelope.

## Database verification

Use Node 24 and run `npm ci` from the repository root. This builds shared and
ledger, including their TypeScript declarations, so your editor can resolve
imports before you start the app. Run `npm run build:packages` to refresh
them after source changes or if you installed with `--ignore-scripts`.
Production-only installs skip compilation and need prebuilt package output.

Run `node apps/api/scripts/migrate.mjs` with `DATABASE_URL` pointing at the
database to migrate. The runner applies
`db/migrations` in filename order under a PostgreSQL advisory transaction
lock. It records applied versions and checksums. A failed batch rolls back
pending changes. Investigate failures against a backup or disposable copy
before retrying an upgrade.

For local tests, use disposable PostgreSQL 17 databases and bind them to
localhost. Set `DATABASE_URL` for `jekro`, `TEST_DATABASE_URL` for
`jekro_test`, and `MIGRATION_DATABASE_URL` for `jekro_migration_test`.
Apply migrations to the first two databases. The migration suite manages its
own schema in the third. Run `npm test` and `npm run test:integration`.

When upgrading from migration 0002, the runner converts historical
`closed` tickets to `done` and increments their versions. The conversion
and migration 0003's final status constraint commit together. Use the
migration runner for this upgrade and retain a backup if the original status
values may be needed for recovery.

The ledger approval service compiles typed Kysely statements against the
approval schema projection in `packages/ledger/src/database.ts`. Update that
projection when a migration changes a column used by approval. The caller
owns the PostgreSQL pool. Authorization and target-version locking use the
same checked-out transaction client as the approval writes. The API owns the
tracker-specific lookup and locks the ticket by project and ticket ID.

## Proposal lifecycle

The ledger takes the target version used to build the payload and preview.
It verifies that version under the target lock before recording a new proposal.
The ledger records the registered `strict` or `none` rule on each proposal.
Approval and execution require the registered rule to match that original rule.
An unknown or changed rule requires a new proposal. Strict actions require the
same locked target version at approval and execution.
A stale approval returns a conflict and leaves the proposal pending.
A stale execution records a terminal failure with cause `stale_proposal`.
An exact idempotency retry returns the original proposal. Changing the
canonical proposal or its base version under the same key returns a conflict.

Pass a positive proposal lifetime in seconds to `DefaultLedgerService` to
override the seven-day default. PostgreSQL sets and checks the deadline.
Expiry applies to pending proposals. The worker sweeps one batch of up
to 100 proposals each minute. The approval
transaction also expires and audits overdue proposals it encounters.

The application supplies the approval authorizer, execution scope authorizer,
and action handlers. The execution scope authorizer checks the current project,
agent and action type on the ledger transaction client. Its authorization data
must stay locked against concurrent permission changes through commit. A
denial records `scope_changed`. An unavailable check aborts the transaction
before the handler runs. Human
and policy callers use `approveAction` with the hash they reviewed. The audit
event records the person ID or the policy rule ID and version. Action
handlers execute PostgreSQL effects on the transaction client supplied by
the ledger and return the result of those writes. The authenticated Express
action routes support all six M1 actions. See [agent management](docs/authenticated-workflow.md#admin-agent-management)
for grants, key issuance, rotation and deactivation. Rejection records a
human decision without queuing work.

Migration 0005 leaves the staleness rule unknown for historical rows. Their
history is preserved, and outstanding work with an unknown rule requires a
fresh proposal with a new key. Deploy the migration before starting updated
callers, with older approval and execution processes stopped so they cannot
bypass the new checks.

## Class A execution

After applying all migrations, run `npm run build:packages` to build the workspace
dependencies and `npm start -w @jekro/worker` with `DATABASE_URL` set. The
worker processes approved internal jobs. Strict actions are `set_status`,
`set_priority`, `assign_ticket` and `close_ticket`. Only the last of these can
set Done. Appending a comment or creating a subticket tolerates later parent
edits. See the [policy and payload table](docs/authenticated-workflow.md#http-contract).
Migration 0006
gives existing agents an empty list of allowed action types. An agent needs
an explicit grant for `set_status`. Apply the migration before starting the
worker. Existing action and audit history is preserved.

A claim consumes one attempt and grants a 60-second lease. The worker locks
the job before the action, rechecks the approved change, checks the agent and
target under row locks, and writes the effect, result, state and audit events
on a single transaction client. Job completion checks the token and expiry
against the database wall clock before commit. The executor returns success
only after PostgreSQL acknowledges the commit.

Action definitions validate payloads before proposal creation and before
execution can apply an effect. A known invalid payload at execution records
`invalid_payload`, fails the action, and completes the job in one transaction.
Unexpected execution errors roll back the transaction. They release the
lease and schedule a retry when the
token is still current. An abandoned claim becomes available after its lease
expires plus the same delay. The delay doubles from one second and caps at 60
seconds. The default budget is five claims. Exhausted jobs become
`dead_letter` and their actions become `needs_review` with an audit event.
A definitive stale or unauthorized action instead records `failed` and
completes its job. Inspect the action events and worker logs when reviewing
dead letters. The worker only claims internal actions. The database retains
`outcome_unknown` for later external execution classes.

## Deployment

See the [production deployment guide](docs/production.md) for Compose setup,
health checks, backup, and demo operating limits.
