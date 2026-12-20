import assert from "node:assert/strict";
import test from "node:test";
import { proposalState, workflowPollingInterval } from "../src/agent-workflow-data.ts";

test("stale and expired proposals cannot be presented as awaiting approval", () => {
  const pending = { status: "proposed", baseVersion: 1, expired: false };
  assert.equal(proposalState(pending, 1, false), "Awaiting approval");
  assert.equal(proposalState(pending, 2, false), "Stale");
  assert.equal(proposalState(pending, 1, true), "Stale");
  assert.equal(proposalState({ ...pending, expired: true }, 1, false), "Expired");
});

test("persisted job and action state determine progress", () => {
  const approved = { status: "approved", jobStatus: "pending" };
  assert.equal(proposalState(approved, 1, false), "Queued");
  assert.equal(proposalState({ ...approved, jobStatus: "running" }, 1, false), "Executing");
  assert.equal(proposalState({ status: "succeeded" }, 2, false), "Executed");
  assert.equal(proposalState({ status: "failed" }, 2, false), "Failed");
  assert.equal(workflowPollingInterval(new Date().toISOString()), 2000);
  assert.equal(workflowPollingInterval("2020-01-01T00:00:00Z"), false);
  assert.equal(workflowPollingInterval(null), false);
});

test("subtickets survive parent edits while closing and assignment require a current version", () => {
  const pending = { status: "proposed", baseVersion: 3, expired: false };
  for (const actionType of ["add_comment", "create_subticket"]) {
    assert.equal(proposalState({ ...pending, actionType }, 4, false), "Awaiting approval");
  }
  for (const actionType of ["set_status", "set_priority", "assign_ticket", "close_ticket"]) {
    assert.equal(proposalState({ ...pending, actionType }, 4, false), "Stale");
  }
});
