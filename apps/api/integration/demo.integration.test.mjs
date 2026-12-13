import { runCoding } from "../../worker/src/coding.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { TicketSummarySchema, DemoSessionSchema, ProjectOverviewSchema, RecentTicketHistorySchema, TicketAgentWorkflowSchema } from "@jekro/shared";
import { decodeJwt, SignJWT } from "jose";
import { Pool } from "pg";
import { createWorkerLedger, runJob } from "../../worker/src/run-job.ts";
import { createApp } from "../src/server.ts";

test("isolated demo sessions, project overview and reset against PostgreSQL", async (t) => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
  assert.equal(url.pathname, "/jekro_test");
  const pool = new Pool({ connectionString: url.href });
  const jwtSecret = randomBytes(32);
  const servers = [];
  t.after(async () => {
    try {
      await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
      await pool.query("TRUNCATE projects CASCADE");
    } finally {
      await pool.end();
    }
  });

  async function start(demoEnabled) {
    const server = createApp({ pool, jwtSecret, demoEnabled }).listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    return async function request(status, path, { token, method = "GET", json = false, body, key } = {}) {
      const headers = new Headers();
      if (token) headers.set("Authorization", `Bearer ${token}`);
      if (json || body) headers.set("Content-Type", "application/json");
      if (key) headers.set("Idempotency-Key", key);
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method, headers, body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json();
      assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
      return { response, data };
    };
  }

  const request = await start(true);
  assert.deepEqual((await request(200, "/readyz")).data, { status: "ready" });
  const disabled = await start(false);
  const post = { method: "POST", json: true };
  const enroll = async () => {
    const { response, data } = await request(201, "/demo/session", post);
    assert.deepEqual(Object.keys(data).sort(), ["expiresAt", "projectId", "token"]);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return DemoSessionSchema.parse(data);
  };
  const overview = async (session) => ProjectOverviewSchema.parse(
    (await request(200, `/projects/${session.projectId}`, { token: session.token })).data,
  );

  await disabled(404, "/demo");
  await disabled(404, "/demo/session", post);
  await disabled(404, "/demo/reset", post);
  await request(200, "/demo");
  await request(415, "/demo/session", { method: "POST" });
  await request(401, "/demo/reset", post);
  const [first, second] = await Promise.all([enroll(), enroll()]);
  assert.notEqual(first.projectId, second.projectId);
  const firstClaims = decodeJwt(first.token);
  assert.notEqual(firstClaims.sub, decodeJwt(second.token).sub);
  assert.equal(firstClaims.demoProjectId, first.projectId);
  assert.equal(Date.parse(first.expiresAt), firstClaims.exp * 1000);
  assert.ok(firstClaims.exp - firstClaims.iat >= 3590 && firstClaims.exp - firstClaims.iat <= 3600);
  assert.equal((await pool.query("SELECT 1 FROM agent_keys")).rowCount, 0);
  await disabled(401, `/projects/${first.projectId}`, { token: first.token });

  const one = await overview(first);
  const two = await overview(second);
  assert.deepEqual(one.ticketCounts, { open: 3, in_progress: 2, in_review: 2, done: 1 });
  assert.equal(one.tickets.length, 8);
  assert.equal(one.mayApprove, true);
  assert.equal(one.pendingApprovals, 0);
  assert.equal(one.agents.length, 1);
  assert.deepEqual(one.agents[0].allowedActions, ["set_status", "set_priority", "add_comment"]);
  assert.ok(one.tickets.every((ticket) => !two.tickets.some(({ id }) => id === ticket.id)));

  const firstPath = `/projects/${first.projectId}`;
  const secondPath = `/projects/${second.projectId}`;
  const openTicket = one.tickets.find(({ status }) => status === "open");
  const otherTicket = two.tickets[0];
  const body = {
    actionType: "set_status", ticketId: openTicket.id, baseVersion: openTicket.version,
    payload: { status: "in_progress" },
  };
  await request(401, firstPath);
  await request(200, `${firstPath}/tickets/${openTicket.id}`, { token: first.token });
  await request(404, `${firstPath}/tickets/${otherTicket.id}`, { token: first.token });
  await request(403, `${firstPath}/actions`, { method: "POST", token: first.token, body });

  const { rows: [normal] } = await pool.query("INSERT INTO projects (name) VALUES ('Non-demo') RETURNING id");
  const normalPath = `/projects/${normal.id}`;
  const plainReviewer = randomUUID();
  await pool.query("INSERT INTO project_memberships VALUES ($1, $2, 'manager')", [normal.id, plainReviewer]);
  const plainToken = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setIssuer("jekro")
    .setAudience("jekro-api").setSubject(plainReviewer).setExpirationTime("10m").sign(jwtSecret);
  await request(200, normalPath, { token: plainToken });
  await request(403, "/demo/reset", { ...post, token: plainToken });
  await request(403, firstPath, { token: plainToken });

  // An accidental membership outside the issued scope must not extend the demo principal.
  await pool.query("INSERT INTO project_memberships VALUES ($1, $2, 'manager'), ($3, $2, 'manager')",
    [second.projectId, firstClaims.sub, normal.id]);
  await request(403, normalPath, { token: first.token });
  await request(403, secondPath, { token: first.token });
  await request(403, `${secondPath}/tickets/${otherTicket.id}`, { token: first.token });
  await request(403, `${secondPath}/tickets/${otherTicket.id}/history`, { token: first.token });

  const statusPath = `${firstPath}/tickets/${openTicket.id}/status`;
  const patch = { method: "PATCH", token: first.token, body: {
    status: "in_review", expectedVersion: openTicket.version,
  } };
  await request(403, `${secondPath}/tickets/${otherTicket.id}/status`, patch);
  await request(403, `${normalPath}/tickets/${openTicket.id}/status`, patch);
  await request(404, `${firstPath}/tickets/${otherTicket.id}/status`, patch);

  // Operators can provision the existing scoped agent credential outside the browser.
  const key = `jekro_${randomBytes(32).toString("base64url")}`;
  await pool.query("INSERT INTO agent_keys (key_hash, project_id, agent_id) VALUES ($1, $2, $3)",
    [createHash("sha256").update(key).digest("hex"), first.projectId, one.agents[0].id]);
  await request(403, firstPath, { token: key });
  await request(403, secondPath, { token: key });
  await request(403, normalPath, { token: key });
  await request(403, "/demo/reset", { ...post, token: key });
  const { data: action } = await request(200, `${firstPath}/actions`, {
    method: "POST", token: key, body, key: "demo-integration",
  });
  assert.equal((await overview(first)).pendingApprovals, 1);
  assert.equal(action.status, "proposed");
  const readTicket = async () =>
    (await request(200, `${firstPath}/tickets/${openTicket.id}`, { token: first.token })).data;
  const original = await readTicket();
  assert.ok(original.description && original.acceptanceCriteria);
  assert.deepEqual(original, { ...openTicket, description: original.description, acceptanceCriteria: original.acceptanceCriteria });
  await request(403, statusPath, { ...patch, token: key });
  const { data: updated } = await request(200, statusPath, patch);
  assert.deepEqual(updated, { ...openTicket, status: "in_review", version: openTicket.version + 1 });
  assert.deepEqual((await overview(first)).ticketCounts, { open: 2, in_progress: 2, in_review: 3, done: 1 });
  const approvalPath = `${firstPath}/actions/${action.id}/approve`;
  await request(403, approvalPath, {
    method: "POST", token: second.token, body: { payloadHash: action.payloadHash },
  });
  assert.equal((await overview(second)).pendingApprovals, 0);
  const { data: stale } = await request(409, approvalPath, {
    method: "POST", token: first.token, body: { payloadHash: action.payloadHash },
  });
  assert.equal(stale.code, "stale_proposal");
  assert.equal((await pool.query("SELECT 1 FROM jobs WHERE action_id = $1", [action.id])).rowCount, 0);
  assert.equal(await runJob(pool, createWorkerLedger(pool)), false);
  assert.deepEqual(await readTicket(), { ...original, ...updated });

  await t.test("browser invocation, persisted review and exactly one worker effect", async () => {
    const [target, executionStale] = one.tickets.filter((ticket) => ticket.status === "open" && ticket.id !== openTicket.id);
    const ticketPath = (id) => `${firstPath}/tickets/${id}`;
    const runPath = (id) => `${ticketPath(id)}/run-demo-agent`;
    const invoke = { ...post, token: first.token, body: { expectedVersion: target.version } };
    const invalid = { ...invoke, body: { expectedVersion: target.version, agentId: one.agents[0].id } };
    await request(400, runPath(target.id), invalid);
    await request(401, runPath(target.id), { ...invoke, token: undefined });
    await disabled(401, runPath(target.id), invoke);
    await disabled(404, `${normalPath}/tickets/${target.id}/run-demo-agent`, { ...invoke, token: plainToken });
    await request(403, runPath(target.id), { ...invoke, token: key });
    await request(403, runPath(target.id), { ...invoke, token: second.token });
    await request(404, runPath(otherTicket.id), invoke);
    await request(403, `${normalPath}/tickets/${target.id}/run-demo-agent`, { ...invoke, token: plainToken });
    const done = one.tickets.find((ticket) => ticket.status === "done");
    await request(409, runPath(done.id), { ...invoke, body: { expectedVersion: done.version } });

    await pool.query("UPDATE project_memberships SET role = 'developer' WHERE project_id = $1 AND user_id = $2",
      [first.projectId, firstClaims.sub]);
    await request(403, runPath(target.id), invoke);
    await pool.query("UPDATE project_memberships SET role = 'manager' WHERE project_id = $1 AND user_id = $2",
      [first.projectId, firstClaims.sub]);

    const workflowPath = `${ticketPath(target.id)}/agent-workflow`;
    await request(403, workflowPath, { token: second.token });
    const getWorkflow = async () => TicketAgentWorkflowSchema.parse(
      (await request(200, workflowPath, { token: first.token })).data,
    );
    const [{ data: created }, { data: retried }] = await Promise.all(
      [request(200, runPath(target.id), invoke), request(200, runPath(target.id), invoke)],
    );
    assert.deepEqual(retried, created);
    const { ticket, proposals, agent } = await getWorkflow();
    const detail = (await request(200, ticketPath(target.id), { token: first.token })).data;
    assert.deepEqual(ticket, detail);
    assert.equal(agent.id, one.agents[0].id);
    assert.equal(proposals.length, 1);
    assert.deepEqual(proposals[0].preview, { status: { from: "open" } });
    assert.deepEqual(proposals[0].payload, { status: "in_progress" });
    assert.equal(proposals[0].payloadHash, created.payloadHash);
    assert.deepEqual((await overview(first)).pendingTicketIds, [target.id]);
    assert.equal((await overview(first)).pendingApprovals, 1);
    assert.equal((await pool.query("SELECT 1 FROM jobs WHERE action_id = $1", [created.id])).rowCount, 0);

    const approvePath = (id) => `${firstPath}/actions/${id}/approve`;
    const approval = { ...post, token: first.token, body: { payloadHash: created.payloadHash } };
    await request(403, approvePath(created.id), { ...approval, token: second.token });
    const { data: incorrect } = await request(409, approvePath(created.id), {
      ...approval, body: { payloadHash: "0".repeat(64) },
    });
    assert.equal(incorrect.code, "proposal_changed");
    assert.equal((await pool.query("SELECT 1 FROM jobs WHERE action_id = $1", [created.id])).rowCount, 0);
    await request(200, approvePath(created.id), approval);
    await request(409, approvePath(created.id), approval);
    const queued = await getWorkflow();
    assert.equal(queued.proposals[0].status, "approved");
    assert.equal(queued.proposals[0].jobStatus, "pending");
    assert.deepEqual(queued.ticket, detail);
    assert.equal((await pool.query("SELECT 1 FROM jobs WHERE action_id = $1", [created.id])).rowCount, 1);

    const worker = createWorkerLedger(pool);
    assert.equal(await runJob(pool, worker), true);
    assert.equal(await runJob(pool, worker), false);
    const executed = await getWorkflow();
    assert.equal(executed.proposals[0].status, "succeeded");
    assert.deepEqual(executed.ticket, { ...detail, version: target.version + 1, status: "in_progress" });
    assert.equal((await request(200, runPath(target.id), invoke)).data.id, created.id);
    const history = RecentTicketHistorySchema.parse(
      (await request(200, `${ticketPath(target.id)}/history?recent=true`, { token: first.token })).data,
    );
    assert.deepEqual(history.events.map((event) => [event.eventType, event.actorName]), [
      ["action_succeeded", null], ["action_executing", null],
      ["action_approved", "Demo reviewer"], ["action_proposed", agent.name],
    ]);

    const { data: staleAtExecution } = await request(200, runPath(executionStale.id), {
      ...invoke, body: { expectedVersion: executionStale.version },
    });
    await request(200, approvePath(staleAtExecution.id), { ...approval, body: { payloadHash: staleAtExecution.payloadHash } });
    const { data: newer } = await request(200, `${ticketPath(executionStale.id)}/status`, {
      ...patch, body: { expectedVersion: executionStale.version, status: "in_review" },
    });
    assert.equal(await runJob(pool, worker), true);
    const { data: failed } = await request(200, `${firstPath}/actions/${staleAtExecution.id}`, { token: first.token });
    assert.equal(failed.status, "failed");
    const refreshed = (await request(200, ticketPath(executionStale.id), { token: first.token })).data;
    assert.deepEqual(TicketSummarySchema.parse(refreshed), newer);
  });

  const coding = firstPath + "/tickets/" + openTicket.id + "/coding-executions";
  const dispatch = { ...post, token: first.token, body: { requestId: randomUUID(), expectedVersion: updated.version } };
  await request(201, coding, dispatch);
  const { data: replacement } = await request(201, "/demo/reset", { ...post, token: first.token });
  await request(401, coding, dispatch);
  await request(401, coding, { token: first.token });
  await runCoding(pool);
  assert.equal((await pool.query("SELECT failure FROM coding_executions WHERE project_id=$1", [first.projectId])).rows[0].failure, "session_ended");
  assert.notEqual(replacement.projectId, first.projectId);
  await request(401, firstPath, { token: first.token });
  await request(401, statusPath, patch);
  await request(401, `${firstPath}/tickets/${openTicket.id}/run-demo-agent`, {
    ...post, token: first.token, body: { expectedVersion: openTicket.version },
  });
  await request(401, "/demo/reset", { ...post, token: first.token });
  await request(401, `${firstPath}/tickets/${openTicket.id}`, { token: key });
  assert.equal((await overview(replacement)).pendingApprovals, 0);
  assert.deepEqual((await overview(replacement)).ticketCounts, one.ticketCounts);
  assert.deepEqual(await overview(second), two);
  assert.equal((await pool.query("SELECT 1 FROM action_events WHERE action_id = $1", [action.id])).rowCount, 1);
  assert.equal((await pool.query("SELECT 1 FROM projects WHERE id = $1", [normal.id])).rowCount, 1);

  // Expired pristine workspaces can be reclaimed; action history remains append-only.
  await pool.query(`UPDATE demo_workspaces SET created_at = now() - interval '2 hours',
    expires_at = now() - interval '1 hour' WHERE project_id = ANY($1::uuid[])`,
  [[first.projectId, second.projectId]]);
  await request(401, secondPath, { token: second.token });
  const locked = await pool.connect();
  try {
    await locked.query("BEGIN");
    await locked.query("SELECT 1 FROM demo_workspaces WHERE project_id = $1 FOR SHARE", [second.projectId]);
    await enroll();
    assert.equal((await pool.query("SELECT 1 FROM projects WHERE id = $1", [second.projectId])).rowCount, 1);
  } finally {
    await locked.query("ROLLBACK");
    locked.release();
  }
  await Promise.all([enroll(), enroll()]);
  await overview(replacement);
  assert.equal((await pool.query("SELECT 1 FROM projects WHERE id = $1", [second.projectId])).rowCount, 0);
  assert.equal((await pool.query("SELECT 1 FROM action_events WHERE action_id = $1", [action.id])).rowCount, 1);

  await t.test("cleanup preserves an expired workspace with a queued execution", async () => {
    const session = await enroll();
    const workspacePath = `/projects/${session.projectId}`;
    const ticket = (await overview(session)).tickets.find(({ status }) => status === "open");
    const { data: proposal } = await request(200, `${workspacePath}/tickets/${ticket.id}/run-demo-agent`, {
      ...post, token: session.token, body: { expectedVersion: ticket.version },
    });
    await request(200, `${workspacePath}/actions/${proposal.id}/approve`, {
      ...post, token: session.token, body: { payloadHash: proposal.payloadHash },
    });
    await pool.query(`UPDATE demo_workspaces SET created_at = now() - interval '2 hours',
      expires_at = now() - interval '1 hour' WHERE project_id = $1`, [session.projectId]);
    await enroll();
    assert.equal((await pool.query("SELECT status FROM jobs WHERE action_id = $1", [proposal.id])).rows[0].status, "pending");
    assert.equal(await runJob(pool, createWorkerLedger(pool)), true);
    const { rows: [updated] } = await pool.query("SELECT status, version FROM tickets WHERE id = $1", [ticket.id]);
    assert.deepEqual(updated, { status: "in_progress", version: ticket.version + 1 });
  });

  await pool.query(`WITH seeded AS (
    INSERT INTO projects (name) SELECT 'Throttle fixture' FROM generate_series(1, 20) RETURNING id
  )
  INSERT INTO demo_workspaces (project_id, reviewer_id, expires_at)
  SELECT id, gen_random_uuid(), now() + interval '1 hour' FROM seeded`);
  const limited = await request(429, "/demo/session", post);
  assert.equal(limited.response.headers.get("Retry-After"), "60");
  const resetLimited = await request(429, "/demo/reset", { ...post, token: replacement.token });
  assert.equal(resetLimited.response.headers.get("Retry-After"), "60");
  await overview(replacement);
});
