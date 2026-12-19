import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { SignJWT } from "jose";
import { Pool } from "pg";
import { createApp } from "../src/server.ts";
import { createWorkerLedger, runJob } from "../../worker/src/run-job.ts";

async function setup(t) {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
  assert.equal(url.pathname, "/jekro_test");
  const pool = new Pool({ connectionString: url.href });
  const jwtSecret = randomBytes(32);
  const server = createApp({ pool, jwtSecret, accountsEnabled: true, demoEnabled: true }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.close();
    await once(server, "close");
    try { await pool.query("TRUNCATE projects CASCADE"); } finally { await pool.end(); }
  });
  const token = (id = randomUUID()) => new SignJWT({ role: "admin" })
    .setProtectedHeader({ alg: "HS256" }).setSubject(id).setIssuer("jekro")
    .setAudience("jekro-api").setExpirationTime("15m").sign(jwtSecret);

  async function request(status, credential, method, path, body, key) {
    const headers = {};
    if (credential) headers.Authorization = `Bearer ${credential}`;
    if (key) headers["Idempotency-Key"] = key;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(origin + path, { method, headers, body: JSON.stringify(body) });
    // Never print credential responses on assertion failure.
    assert.equal(response.status, status, `${method} ${path} returned ${response.status}, expected ${status}`);
    if (status === 429) assert.ok(Number(response.headers.get("retry-after")) > 0);
    if (status === 201) assert.equal(response.headers.get("cache-control"), "no-store");
    return response.status === 204 ? undefined : response.json();
  }

  async function fixture() {
    const { rows: [project] } = await pool.query("INSERT INTO projects(name) VALUES ('Test') RETURNING id");
    async function member(role) {
      const id = randomUUID();
      await pool.query("INSERT INTO project_memberships VALUES ($1,$2,$3)", [project.id, id, role]);
      return token(id);
    }
    return { path: "/projects/" + project.id, admin: await member("admin"), manager: await member("manager") };
  }
  const worker = createWorkerLedger(pool);
  return { pool, origin, token, request, fixture, work: () => runJob(pool, worker) };
}

test("only the project Admin manages agents and one-time credentials", async (t) => {
  const { request, fixture, pool, work } = await setup(t);
  const { path, admin, manager } = await fixture();
  const other = await fixture();
  const agents = path + "/agents";
  const input = { name: "Triage", allowedActions: ["set_status"] };
  for (const actor of [manager, other.admin]) await request(403, actor, "POST", agents, input);
  for (const invalid of [{ allowedActions: ["unknown"] }, { name: "" }, { projectId: randomUUID() }]) {
    await request(400, admin, "POST", agents, { ...input, ...invalid });
  }
  const agent = await request(201, admin, "POST", agents, input);
  const target = agents + "/" + agent.id;
  const keys = target + "/keys";
  const first = await request(201, admin, "POST", keys, {});
  const second = await request(201, admin, "POST", keys, {});
  assert.match(first.key, /^jekro_[\w-]{43}$/);
  assert.notEqual(first.key, second.key);
  const hash = createHash("sha256").update(first.key).digest("hex");
  const { rows: [stored] } = await pool.query("SELECT * FROM agent_keys WHERE id=$1", [first.id]);
  assert.equal(stored.key_hash, hash);
  assert.equal(stored.prefix, first.key.slice(0, 14));
  assert.ok(!JSON.stringify(stored).includes(first.key));
  for (const route of [agents, keys, path]) {
    const data = JSON.stringify(await request(200, admin, "GET", route));
    assert.ok(!data.includes(hash) && !data.includes(first.key));
  }
  for (const actor of [manager, other.admin, first.key]) {
    await request(403, actor, "POST", keys, {});
    await request(403, actor, "PATCH", target, { allowedActions: [] });
    await request(403, actor, "DELETE", keys + "/" + first.id);
    await request(403, actor, "DELETE", target);
  }
  await request(404, other.admin, "POST", other.path + "/agents/" + agent.id + "/keys", {});
  await request(400, admin, "POST", agents, { ...input, name: "leak " + first.key });
  const ticket = await request(201, admin, "POST", path + "/tickets", { title: "Issue" });
  const read = path + "/tickets/" + ticket.id;
  await request(200, first.key, "GET", read);
  await request(204, admin, "DELETE", keys + "/" + first.id);
  await request(401, first.key, "GET", read);
  const body = { actionType: "set_status", payload: { status: "in_progress" }, ticketId: ticket.id, baseVersion: 1 };
  await request(401, first.key, "POST", path + "/actions", body, "revoked");
  await request(400, second.key, "POST", path + "/actions", body, second.key);
  for (const change of ["scope", "deactivate"]) {
    const proposal = await request(200, second.key, "POST", path + "/actions", body, change);
    await request(200, manager, "POST", path + "/actions/" + proposal.id + "/approve", { payloadHash: proposal.payloadHash });
    if (change === "scope") {
      await request(200, admin, "PATCH", target, { allowedActions: [] });
      await request(403, second.key, "GET", read);
    } else {
      await request(204, admin, "DELETE", target);
      await request(401, second.key, "GET", read);
      await request(404, admin, "POST", keys, {});
    }
    assert.equal(await work(), true);
    assert.equal((await request(200, admin, "GET", read)).version, 1);
    const { events } = await request(200, admin, "GET", read + "/history");
    assert.equal(events.at(-1).details.cause, change === "scope" ? "scope_changed" : "agent_revoked");
    assert.ok(!JSON.stringify(events).includes(second.key));
    if (change === "scope") await request(200, admin, "PATCH", target, { allowedActions: input.allowedActions });
  }
});

test("key issuance and proposals are throttled across credentials", async (t) => {
  const { request, fixture } = await setup(t);
  const { path, admin } = await fixture();
  const { id } = await request(201, admin, "POST", path + "/agents", { name: "Agent", allowedActions: ["set_status"] });
  const keys = path + "/agents/" + id + "/keys";
  const tokens = [];
  for (let i = 0; i < 10; i++) tokens.push((await request(201, admin, "POST", keys, {})).key);
  await request(429, admin, "POST", keys, {});
  for (let i = 0; i < 60; i++) await request(400, tokens[i % 10], "POST", path + "/actions", {});
  await request(429, tokens[0], "POST", path + "/actions", {});
});
