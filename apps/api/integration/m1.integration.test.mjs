import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { SignJWT } from "jose";
import { Pool } from "pg";
import { responseModel } from "../../../packages/shared/scripts/openapi.mjs";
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
    try {
      await pool.query("TRUNCATE projects, users CASCADE");
    } finally { await pool.end(); }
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
    const data = response.status === 204 ? undefined : await response.json();
    assert.ok(responseModel(method, path, status).safeParse(data).success, `Response contract: ${method} ${path} ${status}`);
    return data;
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

const grants = ["set_status", "assign_ticket", "close_ticket", "create_subticket", "add_comment", "set_priority"];
async function agentFor(request, path, admin, allowedActions = grants) {
  const { id } = await request(201, admin, "POST", path + "/agents", { name: "Triage", allowedActions });
  const { key } = await request(201, admin, "POST", path + "/agents/" + id + "/keys", {});
  return { id, key };
}

test("assignment, closure and child tickets use scoped, fenced decisions", async (t) => {
  const { request, fixture, pool, work, origin } = await setup(t);
  const { path, admin, manager } = await fixture();
  const other = await fixture();
  const { key } = await agentFor(request, path, admin);
  const target = await agentFor(request, path, admin);
  const foreign = await agentFor(request, other.path, other.admin);
  const membership = async (project) => (await pool.query(
    "SELECT user_id FROM project_memberships WHERE project_id=$1 AND role='manager'", [project.slice(10)],
  )).rows[0].user_id;
  const user = { kind: "user", id: await membership(path) };
  const agent = { kind: "agent", id: target.id };
  const { id } = await request(201, admin, "POST", path + "/tickets", { title: "Parent" });
  const ticket = path + "/tickets/" + id;
  const actions = path + "/actions";
  const propose = (type, payload, baseVersion, status = 200, token = randomUUID()) =>
    request(status, key, "POST", actions, { actionType: type, ticketId: id, payload, baseVersion }, token);
  const review = (p, decision = "approve", code = 200, actor = manager) =>
    request(code, actor, "POST", actions + "/" + p.id + "/" + decision, { payloadHash: p.payloadHash });

  for (const assignee of [{ kind: "agent", id: foreign.id }, { kind: "user", id: await membership(other.path) }]) {
    await request(403, admin, "POST", path + "/tickets", { title: "Invalid", assignee });
    await propose("assign_ticket", { assignee }, 1, 403);
    const column = assignee.kind === "agent" ? "assigned_agent_id" : "assigned_user_id";
    await assert.rejects(pool.query(`UPDATE tickets SET ${column}=$1 WHERE id=$2`, [assignee.id, id]), { code: "23503" });
  }
  await assert.rejects(pool.query("UPDATE tickets SET assigned_user_id=$1, assigned_agent_id=$2 WHERE id=$3",
    [user.id, agent.id, id]), { code: "23514" });
  await propose("set_status", { status: "done" }, 1, 400);
  await propose("close_ticket", { reason: "duplicate", status: "open" }, 1, 400);
  await propose("create_subticket", { title: " " }, 1, 400);
  const close = await propose("close_ticket", { reason: "Duplicate" }, 1);
  await review(close, "reject", 403, key);
  await review(close, "reject", 403, other.admin);
  await review({ ...close, payloadHash: "0".repeat(64) }, "reject", 409);
  await review(close, "reject");
  await review(close, "reject", 409);
  await review(close, "approve", 409);
  assert.equal(await work(), false);
  const rejected = (await request(200, admin, "GET", ticket + "/history")).events.at(-1);
  assert.equal(rejected.actorId, user.id);
  assert.equal(rejected.eventType, "action_rejected");
  assert.equal(rejected.details.rejected_payload_hash, close.payloadHash);

  const child = await propose("create_subticket", { title: "Investigate" }, 1, 200, "child");
  const expired = await propose("close_ticket", { reason: "Expired" }, 1);
  await pool.query("UPDATE actions SET expires_at=now() WHERE id=$1", [expired.id]);
  assert.equal((await review(expired, "reject", 409)).code, "proposal_expired");
  const stale = await propose("close_ticket", { reason: "Stale" }, 1);
  await review(await propose("assign_ticket", { assignee: user }, 1));
  assert.equal(await work(), true);
  assert.deepEqual((await request(200, admin, "GET", ticket)).assignee, user);
  assert.equal((await review(stale, "approve", 409)).code, "stale_proposal");
  await review(child);
  assert.equal(await work(), true);
  const retry = await propose("create_subticket", { title: "Investigate" }, 1, 200, "child");
  assert.equal(retry.id, child.id);
  const { result } = await request(200, admin, "GET", actions + "/" + child.id);
  assert.equal((await request(200, admin, "GET", path + "/tickets/" + result.childId)).parentId, id);
  assert.equal((await pool.query("SELECT FROM tickets WHERE parent_id=$1", [id])).rowCount, 1);

  await pool.query("UPDATE projects SET m1_auto_approve=true WHERE id=$1", [path.slice(10)]);
  const assignment = await propose("assign_ticket", { assignee: agent }, 2);
  assert.equal(assignment.status, "approved");
  await request(204, admin, "DELETE", path + "/agents/" + agent.id);
  assert.equal(await work(), true);
  assert.equal((await request(200, manager, "GET", actions + "/" + assignment.id)).status, "failed");
  assert.deepEqual((await request(200, admin, "GET", ticket)).assignee, user);

  const race = await propose("close_ticket", { reason: "Race" }, 2);
  assert.equal(race.status, "proposed");
  const results = await Promise.all(["approve", "reject"].map((decision) =>
    fetch(origin + actions + "/" + race.id + "/" + decision, { method: "POST",
      headers: { Authorization: "Bearer " + admin, "Content-Type": "application/json" },
      body: JSON.stringify({ payloadHash: race.payloadHash }) })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const approved = (await results.find((r) => r.ok).json()).status === "approved";
  assert.equal(await work(), approved);
  assert.equal((await request(200, admin, "GET", ticket)).status, approved ? "done" : "open");
  assert.equal((await pool.query("SELECT FROM action_events WHERE action_id=$1 AND from_state='proposed'", [race.id])).rowCount, 1);
});

test("policy failure rolls back proposal, approval and enqueue, including on retry", async (t) => {
  const { request, fixture, pool, work } = await setup(t);
  const { path, admin } = await fixture();
  await pool.query("UPDATE projects SET m1_auto_approve=true WHERE id=$1", [path.slice(10)]);
  const { key } = await agentFor(request, path, admin);
  const { id } = await request(201, admin, "POST", path + "/tickets", { title: "Policy" });
  const propose = (status) => request(status, key, "POST", path + "/actions", {
    ticketId: id, actionType: "set_status", payload: { status: "in_review" }, baseVersion: 1,
  }, "automatic");
  await pool.query(`CREATE FUNCTION test_block_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'simulated queue failure'; END $$;
    CREATE TRIGGER test_block_enqueue BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION test_block_enqueue()`);
  try {
    await propose(500);
    for (const table of ["actions", "action_events", "jobs"]) assert.equal((await pool.query("SELECT FROM " + table)).rowCount, 0);
  } finally {
    await pool.query("DROP FUNCTION test_block_enqueue() CASCADE");
  }
  const [one, two] = await Promise.all([propose(200), propose(200)]);
  assert.deepEqual(one, two);
  assert.equal(one.status, "approved");
  assert.equal(await work(), true);
  assert.equal(await work(), false);
  const { events } = await request(200, admin, "GET", path + "/tickets/" + id + "/history");
  assert.equal(events.length, 4);
  assert.equal(events[1].actorType, "policy");
  assert.equal(events[1].actorId, "m1-low-risk");
  assert.equal(events[1].details.policy_rule_version, "1");
  assert.equal(events[1].details.approved_payload_hash, one.payloadHash);
});

test("v1 roles: a Manager cannot grant Admin or demote an Admin", async (t) => {
  const { request, fixture, pool } = await setup(t);
  const { path, admin, manager } = await fixture();
  const { rows: [owner] } = await pool.query(
    "SELECT user_id FROM project_memberships WHERE project_id=$1 AND role='admin'", [path.slice(10)]);
  await request(403, manager, "POST", path + "/members", { userId: randomUUID(), role: "admin" });
  await request(403, manager, "PATCH", path + "/members/" + owner.user_id, { role: "developer" });
  await request(403, manager, "DELETE", path + "/members/" + owner.user_id);
  const members = await request(200, admin, "GET", path + "/members");
  const target = path + "/members/" + members.find((m) => m.role === "manager").userId;
  await request(403, manager, "PATCH", target, { role: "admin" });
  await request(200, admin, "PATCH", target, { role: "admin" });
  assert.equal((await request(200, manager, "GET", path + "/agents")).length, 0);
});

test("v1 visibility: a member listing excludes everyone outside the shared project", async (t) => {
  const { request, fixture, pool } = await setup(t);
  const { path, manager } = await fixture();
  const other = await fixture();
  await request(403, manager, "GET", other.path + "/members");
  const members = await request(200, manager, "GET", path + "/members");
  const local = await pool.query("SELECT user_id FROM project_memberships WHERE project_id=$1 ORDER BY user_id", [path.slice(10)]);
  assert.deepEqual(members.map((m) => m.userId).sort(), local.rows.map((r) => r.user_id));
});

test("v1 assignees: only a member of the ticket project can be assigned", async (t) => {
  const { request, fixture, pool } = await setup(t);
  const { path, admin } = await fixture();
  const other = await fixture();
  const create = async (project, code) => {
    const { rows: [person] } = await pool.query("SELECT user_id FROM project_memberships WHERE project_id=$1 LIMIT 1", [project.slice(10)]);
    const assignee = { kind: "user", id: person.user_id };
    const data = await request(code, admin, "POST", path + "/tickets", { title: "Issue", assignee });
    if (code === 201) assert.deepEqual(data.assignee, assignee);
  };
  await create(other.path, 403);
  await create(path, 201);
});

async function register(request) {
  const input = { username: randomUUID(), password: randomBytes(24).toString("hex") };
  const created = await request(201, null, "POST", "/auth/register", input);
  return { ...created, input };
}

test("local accounts, session restoration and live membership authorization", async (t) => {
  const { pool, request } = await setup(t);
  const account = await register(request);
  const { input, user } = account;
  const { rows: [row] } = await pool.query("SELECT * FROM users WHERE id=$1", [user.id]);
  assert.equal(row.password_hash.length, 64);
  assert.ok(!JSON.stringify(row).includes(input.password));
  await request(409, null, "POST", "/auth/register", input);
  await request(401, null, "POST", "/auth/login", { ...input, password: "incorrect password" });
  const { token } = await request(200, null, "POST", "/auth/login", input);
  assert.deepEqual(await request(200, token, "GET", "/auth/me"), user);
  const { id } = await request(201, token, "POST", "/projects", { name: "Test" });
  const project = "/projects/" + id;
  const invitee = await register(request);
  assert.deepEqual(await request(200, invitee.token, "GET", "/projects"), []);
  await request(403, invitee.token, "GET", project);
  await request(201, token, "POST", project + "/members", { userId: invitee.user.id, role: "submitter" });
  assert.deepEqual(await request(200, invitee.token, "GET", "/projects"), [{ id, name: "Test", role: "submitter" }]);
  await request(403, invitee.token, "POST", project + "/tickets", {
    title: "Assignment", assignee: { kind: "user", id: user.id },
  });
  await request(204, token, "DELETE", project + "/members/" + invitee.user.id);
  await request(403, invitee.token, "GET", project);
  await request(403, token, "DELETE", project + "/members/" + user.id);
  const demo = await request(201, null, "POST", "/demo/session", {});
  await request(403, demo.token, "POST", "/projects", { name: "Escalation" });
  await request(403, demo.token, "GET", "/projects");
  await request(403, demo.token, "POST", "/projects/" + demo.projectId + "/members", { userId: user.id, role: "manager" });
  for (let i = 0; i < 15; i++) await request(400, null, "POST", "/auth/login", {});
  await request(429, null, "POST", "/auth/login", {});
});

test("Scenario A: a registered Admin, assigned HTTP agent, two policies and human close", async (t) => {
  const { runTriage, triageGrants } = await import("../../worker/src/triage.ts");
  const { request, pool, origin, work } = await setup(t);
  const { token, user } = await register(request);
  const { id: projectId } = await request(201, token, "POST", "/projects", { name: "Platform" });
  const path = "/projects/" + projectId;
  const { id, key } = await agentFor(request, path, token, triageGrants);
  const ticket = await request(201, token, "POST", path + "/tickets", {
    title: "Login button unresponsive on Safari", assignee: { kind: "agent", id },
  });
  const ticketUrl = path + "/tickets/" + ticket.id;
  const input = { projectId, ticketId: ticket.id, baseVersion: ticket.version };
  const other = await agentFor(request, path, token, triageGrants);
  await assert.rejects(runTriage(input, { api: origin, key: other.key }), /not assigned/);
  const run = () => runTriage(input, { api: origin, key });
  // Use the real claim and execution path while the HTTP runner polls.
  let active = true;
  const poll = async () => {
    while (active) {
      if (!await work()) await new Promise((resolve) => setTimeout(resolve, 30));
    }
  };
  const worker = poll();
  let actions;
  try { actions = await run(); } finally { active = false; await worker; }
  const pending = await request(200, token, "GET", path + "/actions?state=proposed");
  assert.equal(pending.proposals.length, 1);
  const [close] = pending.proposals;
  assert.equal(close.id, actions.closure);
  assert.equal(close.baseVersion, 2);
  assert.deepEqual(close.preview.status, { from: "open", to: "done" });
  assert.equal((await request(200, token, "GET", ticketUrl)).priority, "high");
  const review = path + "/actions/" + close.id + "/approve";
  await request(403, key, "POST", review, { payloadHash: close.payloadHash });
  await request(409, token, "POST", review, { payloadHash: "0".repeat(64) });
  await request(200, token, "POST", review, { payloadHash: close.payloadHash });
  assert.equal(await work(), true);
  assert.deepEqual(await run(), actions);
  assert.equal(await work(), false);
  const updated = await request(200, token, "GET", ticketUrl);
  assert.equal(updated.status, "done");
  assert.equal(updated.version, 3);
  const { events } = await request(200, token, "GET", ticketUrl + "/history");
  assert.equal(events.length, 12);
  assert.deepEqual(events.filter((e) => e.eventType === "action_approved").map((e) => e.actorId),
    ["m1-low-risk", "m1-low-risk", user.id]);
  assert.equal((await pool.query("SELECT FROM ticket_comments WHERE ticket_id=$1", [ticket.id])).rowCount, 1);
  assert.equal((await pool.query("SELECT FROM jobs WHERE status='completed' AND attempts=1")).rowCount, 3);
});

test("project endpoint matrix denies missing, foreign human and foreign agent credentials", async (t) => {
  const { request, fixture, pool } = await setup(t);
  const local = await fixture();
  const other = await fixture();
  const { path, admin } = local;
  const foreign = await agentFor(request, other.path, other.admin);
  const agent = await agentFor(request, path, admin);
  const { id } = await request(201, admin, "POST", path + "/tickets", { title: "Private" });
  const ticket = "/tickets/" + id;
  const body = { ticketId: id, baseVersion: 1, actionType: "close_ticket", payload: { reason: "Duplicate" } };
  const { id: actionId, payloadHash } = await request(200, agent.key, "POST", path + "/actions", body, "matrix");
  const action = "/actions/" + actionId;
  const target = "/agents/" + agent.id;
  const [key] = await request(200, admin, "GET", path + target + "/keys");
  const [member] = await request(200, admin, "GET", path + "/members");
  const person = "/members/" + member.userId;
  const routes = [
    ["GET", ""], ["GET", "/agent"], ["GET", "/members"], ["POST", "/members", member],
    ["PATCH", person, { role: "developer" }], ["DELETE", person],
    ["GET", "/agents"], ["POST", "/agents", { name: "Agent", allowedActions: grants }],
    ["PATCH", target, { name: "Changed" }], ["DELETE", target],
    ["GET", target + "/keys"], ["POST", target + "/keys", {}], ["DELETE", target + "/keys/" + key.id],
    ["POST", "/tickets", { title: "Foreign" }], ["GET", ticket],
    ["DELETE", ticket, { expectedVersion: 1 }],
    ["PUT", ticket, { title: "Change", priority: "normal", status: "done", expectedVersion: 1,
      description: "", acceptanceCriteria: "" }],
    ["PATCH", ticket + "/status", { status: "done", expectedVersion: 1 }],
    ["GET", ticket + "/history"], ["GET", ticket + "/agent-workflow"],
    ["POST", ticket + "/run-demo-agent", { expectedVersion: 1 }],
    ["GET", ticket + "/coding-executions"], ["GET", ticket + "/coding-executions/" + randomUUID()],
    ["POST", ticket + "/coding-executions", { requestId: randomUUID(), expectedVersion: 1 }],
    ["GET", "/actions?state=proposed"], ["POST", "/actions", body], ["GET", action],
    ["POST", action + "/approve", { payloadHash }], ["POST", action + "/reject", { payloadHash }],
  ];
  for (const [method, route, input] of routes) {
    await request(401, null, method, path + route, input, "unauthenticated");
    for (const credential of [other.admin, foreign.key]) {
      await request(403, credential, method, path + route, input, "foreign");
    }
  }
  for (const [method, route, input] of routes.filter(([, route]) => route.startsWith(target))) {
    await request(404, other.admin, method, other.path + route, input);
  }
  for (const [method, route, data] of [["GET", "/auth/me"], ["GET", "/projects"], ["POST", "/projects", { name: "New" }]]) {
    await request(401, null, method, route, data);
    await request(403, agent.key, method, route, data);
  }
  const limited = await agentFor(request, path, admin, ["add_comment"]);
  await request(403, limited.key, "POST", path + "/actions", body, "missing-grant");
  await request(400, limited.key, "POST", path + "/actions",
    { ...body, actionType: "add_comment", payload: { body: "secret " + limited.key } }, "no-key-in-history");
  await request(404, limited.key, "GET", path + action);
  assert.deepEqual((await request(200, limited.key, "GET", path + ticket + "/history")).events, []);
  assert.equal((await pool.query("SELECT FROM jobs")).rowCount, 0);
  assert.equal((await pool.query("SELECT FROM actions")).rowCount, 1);
});

test("request and worker logs correlate without credentials or payloads", async (t) => {
  const lines = [];
  t.mock.method(console, "log", (line) => lines.push(line));
  t.mock.method(console, "error", (line) => lines.push(line));
  const { request, work, origin } = await setup(t);
  const { token, input } = await register(request);
  const { id } = await request(201, token, "POST", "/projects", { name: "Logging" });
  const path = "/projects/" + id;
  const { key } = await agentFor(request, path, token);
  const ticket = await request(201, token, "POST", path + "/tickets", { title: "Not for logs" });
  const body = randomUUID();
  const response = await fetch(origin + path + "/actions?untrusted=" + body, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key, "Idempotency-Key": body },
    body: JSON.stringify({ ticketId: ticket.id, baseVersion: 1, actionType: "add_comment", payload: { body } }),
  });
  const action = await response.json();
  assert.equal(await work(), true);
  for (const secret of [input.password, input.username, token, key, body, ticket.title]) {
    assert.ok(!lines.join("\n").includes(secret));
  }
  const logs = lines.map((line) => JSON.parse(line)).filter((line) => line.action_id === action.id);
  assert.deepEqual(logs.map((line) => line.event), ["api_request", "job_claimed", "job_finished"]);
  assert.equal(logs[0].request_id, response.headers.get("x-request-id"));
});

test("human reassignment and deletion preserve evidence and fence pending and queued work", async (t) => {
  const { request, fixture, pool, work, token } = await setup(t);
  const { path, admin, manager } = await fixture();
  const agent = await agentFor(request, path, admin);
  const member = randomUUID();
  await pool.query("INSERT INTO project_memberships VALUES ($1,$2,'developer')", [path.slice(10), member]);
  const developer = await token(member);
  const user = { kind: "user", id: member };
  const { id } = await request(201, admin, "POST", path + "/tickets", { title: "Archive" });
  const ticket = path + "/tickets/" + id;
  const edit = (expectedVersion, assignee, status = 200) => request(status, developer, "PUT", ticket, {
    title: "Archive", priority: "normal", status: "open", description: "", acceptanceCriteria: "", expectedVersion, assignee,
  });
  await edit(1, { kind: "user", id: randomUUID() }, 403);
  assert.deepEqual((await edit(1, user)).assignee, user);
  assert.equal((await edit(2, user)).version, 2);
  assert.equal((await edit(2)).version, 2);
  await edit(1, null, 409);
  assert.equal((await edit(2, { kind: "agent", id: agent.id })).version, 3);
  assert.equal((await edit(3, null)).assignee, undefined);
  assert.equal((await edit(4, user)).version, 5);

  const actions = path + "/actions";
  const propose = (key, actionType = "add_comment", payload = { body: key }, status = 200) =>
    request(status, agent.key, "POST", actions, { actionType, payload, ticketId: id, baseVersion: 5 }, key);
  const approve = (action, status = 200) =>
    request(status, manager, "POST", actions + "/" + action.id + "/approve", { payloadHash: action.payloadHash });
  const completed = await propose("kept");
  await approve(completed);
  assert.equal(await work(), true);
  const before = await request(200, admin, "GET", actions + "/" + completed.id);
  const queued = [await propose("blocked"), await propose("child", "create_subticket", { title: "Child" }),
    await propose("strict", "close_ticket", { reason: "Duplicate" })];
  for (const action of queued) await approve(action);
  const pending = await propose("pending");
  assert.equal((await request(200, admin, "GET", path)).pendingApprovals, 1);
  for (const actor of [developer, agent.key]) await request(403, actor, "DELETE", ticket, { expectedVersion: 5 });
  await request(400, admin, "DELETE", ticket, {});
  await request(409, manager, "DELETE", ticket, { expectedVersion: 4 });
  await request(204, manager, "DELETE", ticket, { expectedVersion: 5 });
  await request(404, admin, "DELETE", ticket, { expectedVersion: 5 });
  await edit(6, null, 404);
  await assert.rejects(pool.query("UPDATE tickets SET deleted_at=NULL WHERE id=$1", [id]), /immutable/);
  await request(404, admin, "POST", ticket + "/coding-executions", { requestId: randomUUID(), expectedVersion: 6 });
  for (const suffix of ["", "/agent-workflow"]) await request(404, admin, "GET", ticket + suffix);
  const overview = await request(200, admin, "GET", path);
  assert.deepEqual(overview.tickets, []);
  assert.deepEqual(overview.ticketCounts, {});
  assert.equal(overview.pendingApprovals, 0);
  assert.deepEqual((await request(200, manager, "GET", actions + "?state=proposed")).proposals, []);
  await approve(pending, 404);
  await propose("late", "add_comment", { body: "Late" }, 404);
  assert.equal((await propose("kept")).id, completed.id);
  for (const action of queued) {
    assert.equal(await work(), true);
    assert.equal((await request(200, admin, "GET", actions + "/" + action.id)).status, "failed");
  }
  assert.equal(await work(), false);
  const history = await request(200, manager, "GET", ticket + "/history");
  assert.equal(history.deletion.version, 6);
  assert.deepEqual(history.deletion.assignee, user);
  assert.equal(history.deletion.actorId, (await request(200, admin, "GET", path + "/members")).find(m => m.role === "manager").userId);
  assert.equal(history.events.filter(e => e.details.cause === "target_missing").length, 3);
  assert.deepEqual(await request(200, admin, "GET", actions + "/" + completed.id), before);
  assert.deepEqual((await pool.query("SELECT body FROM ticket_comments WHERE ticket_id=$1", [id])).rows, [{ body: "kept" }]);
  assert.equal((await pool.query("SELECT FROM tickets WHERE parent_id=$1", [id])).rowCount, 0);
  await request(204, admin, "DELETE", path + "/members/" + member);
});

test("active children block deletion and competing writes have just one winner", async (t) => {
  const { request, fixture, pool, origin } = await setup(t);
  const { path, admin } = await fixture();
  const { id } = await request(201, admin, "POST", path + "/tickets", { title: "Parent" });
  const { rows: [child] } = await pool.query(
    "INSERT INTO tickets(project_id,parent_id,title) VALUES ($1,$2,'Child') RETURNING id", [path.slice(10), id]);
  const ticket = path + "/tickets/" + id;
  await request(409, admin, "DELETE", ticket, { expectedVersion: 1 });
  assert.equal((await request(200, admin, "GET", path + "/tickets/" + child.id)).parentId, id);
  await request(204, admin, "DELETE", path + "/tickets/" + child.id, { expectedVersion: 1 });
  const write = (method, suffix, data) => fetch(origin + ticket + suffix, {
    method, body: JSON.stringify({ expectedVersion: 1, ...data }),
    headers: { Authorization: "Bearer " + admin, "Content-Type": "application/json" },
  });
  const [deletion, change] = await Promise.all([write("DELETE", ""), write("PATCH", "/status", { status: "done" })]);
  assert.ok((deletion.status === 204 && change.status === 404) || (deletion.status === 409 && change.status === 200));
  assert.equal((await pool.query("SELECT version FROM tickets WHERE id=$1", [id])).rows[0].version, 2);
});

test("OpenTelemetry spans follow committed proposal, review and execution without exposing payloads", async (t) => {
  const { reportMetrics } = await import("../../worker/src/metrics.ts");
  const previous = process.env.JEKRO_TELEMETRY;
  t.after(() => {
    if (previous === undefined) delete process.env.JEKRO_TELEMETRY;
    else process.env.JEKRO_TELEMETRY = previous;
  });
  process.env.JEKRO_TELEMETRY = "true";
  const lines = [];
  t.mock.method(console, "log", line => lines.push(JSON.parse(line)));
  const { request, fixture, pool, work } = await setup(t);
  const { path, admin, manager } = await fixture();
  const { key } = await agentFor(request, path, admin);
  const title = randomUUID();
  const { id } = await request(201, admin, "POST", path + "/tickets", { title });
  const body = randomUUID();
  const action = await request(200, key, "POST", path + "/actions", {
    actionType: "add_comment", ticketId: id, baseVersion: 1, payload: { body },
  }, body);
  await request(200, manager, "POST", path + "/actions/" + action.id + "/approve", { payloadHash: action.payloadHash });
  await reportMetrics(pool);
  assert.equal(await work(), true);
  await reportMetrics(pool);
  const spans = lines.filter(line => line.event === "action_span");
  assert.deepEqual(spans.map(s => s.name), ["action.propose", "action.approve", "action.execute"]);
  assert.equal(new Set(spans.map(s => s.trace_id)).size, 1);
  assert.equal(spans[1].parent_span_id, spans[0].span_id);
  assert.equal(spans[2].parent_span_id, spans[1].span_id);
  assert.ok(spans.every(s => s.action_id === action.id && !s.error && s.duration_ms >= 0));
  const [queued, completed] = lines.filter(line => line.event === "ledger_metrics");
  assert.equal(queued.queue_depth, 1);
  assert.equal(completed.queue_depth, 0);
  assert.equal(completed.actions_by_state.succeeded, 1);
  assert.equal(completed.completed, 1);
  assert.equal(completed.retries, 0);
  assert.equal(completed.dead_letters, 0);
  assert.ok(lines.find(line => line.event === "job_claimed").queue_age_ms >= 0);
  for (const secret of [title, body, key, admin, manager, action.payloadHash]) {
    assert.ok(!JSON.stringify(lines).includes(secret));
  }
});
