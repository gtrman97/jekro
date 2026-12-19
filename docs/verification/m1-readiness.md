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
