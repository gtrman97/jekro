import assert from "node:assert/strict";
import test from "node:test";
import { totalTickets } from "../src/dashboard-data.ts";
import { restoreSession, saveSession } from "../src/session.ts";

const session = {
  token: "demo-token",
  projectId: "6426e59e-6060-462a-81df-99b10db422a1",
  expiresAt: "2026-01-01T12:00:00.000Z",
};

test("keeps a demo session across reloads until its expiration boundary", () => {
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key),
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
  saveSession(storage, session);
  const expires = Date.parse(session.expiresAt);
  assert.deepEqual(restoreSession(storage, expires - 1), { session, expired: false });
  assert.deepEqual(restoreSession(storage, expires), { session: null, expired: true });
  assert.equal(data.size, 0);
  assert.deepEqual(restoreSession(storage, expires), { session: null, expired: false });
  saveSession(storage, session);
  saveSession(storage, null);
  assert.equal(data.size, 0);
});

test("handles unavailable and corrupted session storage", () => {
  for (const storage of [
    { getItem() { throw new Error("Storage denied"); } },
    { getItem: () => "invalid JSON" },
  ]) {
    assert.deepEqual(restoreSession(storage), { session: null, expired: false });
  }
});

test("uses persisted status totals including an empty project", () => {
  assert.equal(totalTickets({ open: 3, in_progress: 2, in_review: 2, done: 1 }), 8);
  assert.equal(totalTickets({}), 0);
});
