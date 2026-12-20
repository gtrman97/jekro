# ADR-0010 — Preserve ticket evidence on deletion

**Status** Proposed for review
**Date** 2026-12-20

## Context

FR-3 requires deletion. FR-8 and ADRs 0004, 0007 and 0008 require a
trustworthy history of changes, including work approved before deletion.
A human deletion is outside the six M1 agent actions.

## Options considered

Physical deletion would break references or require a separate archive
and reconciliation with in-flight work. A new agent action or cancellation
state would expand the approval policy. Keeping a final immutable ticket
version allows existing action events and results to remain unchanged.

## Decision proposed

Keep the ticket and record deletion on the row under the existing scoped
write lock. Require an Admin or Manager and the current version. Preserve
the last assignee as evidence and clear live assignment references. Restrict
the history of the human decision to project members. Block deletion while
any child remains undeleted, since completed tickets can reopen.

Every proposal, approval and execution needs a live target under lock.
Only strict actions compare versions at approval and execution. Remove
deleted targets from review lists, retain the normal expiry sweep, and
fail queued work against a missing target through the fenced Class A path.
Never record a fabricated reviewer decision.

## Consequences

Repeated deletion returns 404. There is no restore, purge or agent deletion
operation. Old evidence and demo projects with deleted tickets consume
storage. Comments and child creation now serialize with edits of their
target. Operators must upgrade the API and worker together before enabling
writes. See the [HTTP lifecycle](../authenticated-workflow.md#assignment-and-soft-deletion).
