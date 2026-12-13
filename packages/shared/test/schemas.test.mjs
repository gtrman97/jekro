import test from "node:test";
import assert from "node:assert/strict";

import {
  ProposeInternalActionSchema,
  CodingResultSchema,
  TicketStatusSchema,
  CreateTicketSchema,
} from "@jekro/shared";

test("accepts a valid ticket status", () => {
  assert.equal(TicketStatusSchema.parse("open"), "open");
});

test("rejects an invalid ticket status", () => {
  const result = TicketStatusSchema.safeParse("archived");

  assert.equal(result.success, false);
});

test("accepts a valid ticket creation request", () => {
  const result = CreateTicketSchema.parse({
    title: "Fix login button",
  });

  assert.deepEqual(result, {
    title: "Fix login button",
  });
});

test("rejects an empty ticket title", () => {
  const result = CreateTicketSchema.safeParse({
    title: "   ",
  });

  assert.equal(result.success, false);
});

test("validates priority and preserves the exact bytes of a valid comment", () => {
  const target = { ticketId: "4fc81b3e-5fa8-4ad8-8605-ece58666853b", baseVersion: 1 };
  const priority = { ...target, actionType: "set_priority", payload: { priority: "urgent" } };
  assert.deepEqual(ProposeInternalActionSchema.parse(priority), priority);
  for (const payload of [{ priority: "critical" }, { priority: "high", status: "open" }]) {
    assert.equal(ProposeInternalActionSchema.safeParse({ ...priority, payload }).success, false);
  }

  const comment = { ...target, actionType: "add_comment", payload: { body: "  First line\nSecond line 📝  " } };
  assert.deepEqual(ProposeInternalActionSchema.parse(comment), comment);
  for (const body of ["", " \n ", "x".repeat(2001), "null\u0000byte", "\uD800"]) {
    assert.equal(ProposeInternalActionSchema.safeParse({ ...comment, payload: { body } }).success, false);
  }
});

test("simulation artifacts reject extra diagnostics, invalid text and false validation claims", () => {
  const result = { simulated: true, summary: "Example", diff: "+example",
    validation: "Simulated pass · No repository tests were run." };
  assert.deepEqual(CodingResultSchema.parse(result), result);
  for (const change of [{ simulated: false }, { logs: "private" }, { validation: "All tests passed" },
    { summary: "a".repeat(513) }, { diff: "\u0000" }, { diff: "a".repeat(4097) }]) {
    assert.equal(CodingResultSchema.safeParse({ ...result, ...change }).success, false);
  }
});
