# Simulated coding executions

## Try it

1. Use Node 24 and Docker Compose v2. Run `npm ci` and `npm run dev` at the repository root. Open http://127.0.0.1:5173 and select **Try Demo**.
2. Select **Create ticket**. Enter a title, description and acceptance criteria, keep **Open**, then create it and open its detail page.
3. Under **Coding agent**, choose **Start simulated task**. The page polls active runs every second. The worker can finish between polls. Expand **Task snapshot and timing** for the persisted timing and original requirements.
4. Check the proposed fixture diff, summary and simulated validation. Reload and compare. No files changed and no tests ran in the repository.
5. Choose **Edit ticket**, change acceptance criteria and **Save changes**. Check the earlier snapshot warning and unchanged diff. Run again to compare versions.
6. Under **Agent workflow**, choose **Run Agent**, review and approve the status proposal. Only this separate workflow changes ticket status.
7. To verify contention, use the [individual startup commands](browser-demo.md) with the worker stopped. Queue one run and try another ticket in the same project. Expect a conflict. Start the worker and refresh the second ticket after the first completes.

## Contract and boundaries

Under `/projects/:projectId/tickets/:ticketId/coding-executions`, human members can GET the latest ten executions or GET `/:executionId` for one. Send the normal bearer token. Admin, manager and developer roles can POST JSON with only `expectedVersion` (integer) and `requestId` (UUID). Generate a fresh UUID per intent and reuse it on transport retries. A new run returns 201. Replaying a key for the same project, requester, ticket and version returns 200 and current state, even after edits. Rebinding a key, a stale new dispatch or another active project run returns 409.

The API locks demo scope, membership and the source ticket for dispatch. The queued insert and snapshot commit together. A partial unique index arbitrates competing inserts. The snapshot contains project, ticket, base version, title, description and acceptance criteria. No API or worker operation revises it. Later edits or scripted changes advance the ticket version independently. Demo reset revokes access. The worker checks demo validity on claim and completion. Eligible demo cleanup cascades through ticket deletion, including request keys. Ordinary histories have no automatic expiry.

## Worker and recovery

The existing poll loop processes an action and checks the coding queue. A short SKIP LOCKED claim moves queued to running with a new UUID fence and 60-second lease. The provider receives only the parsed task outside the transaction. Its run method returns unknown data for strict validation. Tests inject failing implementations directly. The simulator JSON-encodes previews of at most 160 characters per requirements field. It has no shell, network, repository or credential operations. Ticket text is visible to project members. Keep secrets out of tickets.

Only the matching unexpired claim can commit succeeded with a result or failed with a fixed reason. Duration spans first claim to completion including recovery gaps. A crash before completion permits re-execution after expiry, up to three provider attempts. The next claim records interrupted. Invalid output and provider exceptions fail immediately without storing diagnostics. A stopped worker leaves durable work for restart. This is not exactly-once execution.

The summary and diff are limited to 512 and 4096 characters. Validation is a fixed simulation label. PostgreSQL caps serialized task and result JSON at 80,000 and 32,768 bytes. React displays text. See [ADR-0009](adr/0009-coding-executions.md).

## Deployment and remaining work

Apply additive migration 0013 with `node apps/api/scripts/migrate.mjs` against the intended DATABASE_URL before deploying API and worker together. Development startup and production Compose run migrations. No new secrets or dependencies. For rollback stop dispatch, drain runs, restore previous binaries and leave the table intact. Review backups and retention before any later removal migration.

This exercises part of M3 FR-16 via manual dispatch. M1 and M2 commitments remain unchanged. Assignment automation, isolated execution, GitHub integration, MCP, cost controls and seeded evaluation remain open. The [offline spike](codex-sdk-spike.md) demonstrates independent artifact checks. Its CLI and Git operations stay outside this process.

Before adding a Codex adapter, review authenticated fixture testing, credential isolation, repository allowlisting, disposable workspaces without host mounts or Docker socket, default-deny egress, time and resource limits, usage caps, independent diff and test verification, and log redaction. Separate long-running execution from the ledger poll loop. Define heartbeat, cancellation and ambiguous-outcome reconciliation before enabling paid work. Never inherit simulation retries for paid calls. Publishing requires scoped GitHub App tokens, approval bound to the exact reviewed artifact and target, reconciliation and human merge review.
