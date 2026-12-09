import assert from "node:assert/strict";
import test from "node:test";
import { boardStatuses, groupTickets, statusMove } from "../src/board-data.ts";

const ticket = { id: "b283927a-e50b-48fd-964e-c8416b3e2727", title: "Seeded ticket", status: "open", version: 7 };

test("groups persisted ticket statuses in board order and includes empty columns", () => {
  const review = { ...ticket, id: "a25f0942-b050-4be1-b241-29dd4e3ed608", status: "in_review" };
  assert.deepEqual(boardStatuses, ["open", "in_progress", "in_review", "done"]);
  assert.deepEqual(groupTickets([review, ticket]), {
    open: [ticket], in_progress: [], in_review: [review], done: [],
  });
});

test("builds a version-bound move and ignores unchanged, canceled or invalid destinations", () => {
  assert.deepEqual(statusMove(ticket, "done"), { ticketId: ticket.id, status: "done", expectedVersion: 7 });
  assert.equal(statusMove(ticket, "open"), undefined);
  assert.equal(statusMove(ticket, undefined), undefined);
  assert.equal(statusMove(ticket, "closed"), undefined);
  assert.equal(statusMove(undefined, "done"), undefined);
});
