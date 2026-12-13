# ADR-0009: Persist coding executions as ticket artifacts

**Status:** Proposed
**Date:** 2026-12-13

## Context

FR-16 needs a background runner with reviewable output. A simulation has no authority to update a ticket or publish a patch. Ledger actions carry approval, effect and audit semantics that would misrepresent this work.

## Options considered

- Reusing action jobs would require synthetic approvals or loosening the action foreign key and execution policy.
- A separate broker would add a second durability boundary and deployment dependency.
- A PostgreSQL execution row can carry the immutable task, lease and terminal output together.

## Decision

Use the third option with ADR-0004's claim and fencing pattern and the existing worker process. Enforce one active row per project in PostgreSQL. Keep dispatch human-only with ticket editor privileges. Scope reads to human members. The only provider is a pure simulator. A future publish operation must go through separate approval and external effect handling under ADRs 0007 and 0008.

## Consequences

The simulator may repeat after interruption. A single fenced update commits the outcome. Inline bounded JSON simplifies retrieval but history grows with dispatch volume. Demo cleanup can remove artifacts with their ticket. Long-running or paid providers need separate isolation, budgets and recovery policy before enabling them. See the [runbook](../coding-executions.md).
