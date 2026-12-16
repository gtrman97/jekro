import { runCoding, simulation } from "../../worker/src/coding.ts";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { claimNextJob } from "@jekro/ledger";
import { SignJWT } from "jose";
import { Pool } from "pg";
import { createApp } from "../src/server.ts";
import { createWorkerLedger, runJob } from "../../worker/src/run-job.ts";

test("authenticated project workflow through the ledger and real worker", async (t) => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
  assert.equal(url.pathname, "/jekro_test");
  const pool = new Pool({ connectionString: url.href });
  const jwtSecret = randomBytes(32);
  const server = createApp({ pool, jwtSecret }).listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    try {
      await pool.query("TRUNCATE action_events, jobs, actions, agents, tickets, projects CASCADE");
    } finally {
      await pool.end();
    }
  });
  await once(server, "listening");

  async function fixture(name) {
    const { rows: [ids] } = await pool.query(`
      WITH p AS (INSERT INTO projects (name) VALUES ($1) RETURNING id),
      a AS (
        INSERT INTO agents (project_id, name, allowed_action_types)
        SELECT id, 'Scripted agent', ARRAY['set_status'] FROM p RETURNING id
      ), t AS (INSERT INTO tickets (project_id, title) SELECT id, 'Seeded ticket' FROM p RETURNING id)
      SELECT p.id AS "projectId", a.id AS "agentId", t.id AS "ticketId" FROM p, a, t
    `, [name]);
    const key = `jekro_${randomBytes(32).toString("base64url")}`;
    await pool.query("INSERT INTO agent_keys (key_hash, project_id, agent_id) VALUES ($1, $2, $3)", [
      createHash("sha256").update(key).digest("hex"), ids.projectId, ids.agentId,
    ]);
    return { ...ids, key, path: `/projects/${ids.projectId}` };
  }

  async function token(id, { expiry = "10m", secret = jwtSecret, audience = "jekro-api" } = {}) {
    return new SignJWT({ role: "admin" })
      .setProtectedHeader({ alg: "HS256" }).setSubject(id).setIssuer("jekro")
      .setAudience(audience).setExpirationTime(expiry).sign(secret);
  }
  async function member(projectId, role) {
    const id = randomUUID();
    await pool.query("INSERT INTO project_memberships VALUES ($1, $2, $3)", [projectId, id, role]);
    return { id, jwt: await token(id) };
  }

  async function request(status, path, { credential, body, method = "GET", key } = {}) {
    const headers = {};
    if (credential) headers.Authorization = `Bearer ${credential}`;
    if (key) headers["Idempotency-Key"] = key;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers, body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
    return data;
  }

  const local = await fixture("Local");
  const other = await fixture("Other");
  const manager = await member(local.projectId, "manager");
  const developer = await member(local.projectId, "developer");
  const outsider = await member(other.projectId, "admin");
  const proposal = {
    actionType: "set_status", ticketId: local.ticketId, baseVersion: 1, payload: { status: "in_progress" },
  };
  const propose = (status, { credential = local.key, body = proposal, key = "triage-1", path = local.path } = {}) =>
    request(status, `${path}/actions`, { method: "POST", credential, body, key });

  await t.test("authenticates credentials and checks proposal permissions", async () => {
    await propose(401, { credential: null });
    for (const badToken of [
      await token(manager.id, { secret: randomBytes(32) }),
      await token(manager.id, { expiry: 1 }),
      await token(manager.id, { audience: "other-service" }),
    ]) {
      await request(401, `${local.path}/tickets/${local.ticketId}`, { credential: badToken });
    }
    await propose(401, { credential: `jekro_${randomBytes(32).toString("base64url")}` });
    await propose(403, { credential: manager.jwt });
    await propose(403, { credential: other.key });
    await propose(404, { body: { ...proposal, ticketId: other.ticketId } });
    await propose(400, { body: { ...proposal, agentId: other.agentId } });
    await propose(400, { body: { ...proposal, payload: { ...proposal.payload, projectId: other.projectId } } });
    await pool.query("UPDATE agents SET allowed_action_types = '{}' WHERE id = $1", [local.agentId]);
    await propose(403);
    await pool.query("UPDATE agents SET allowed_action_types = ARRAY['set_status'] WHERE id = $1", [local.agentId]);
    assert.equal((await pool.query("SELECT 1 FROM actions")).rowCount, 0);
  });

  const [created, retry] = await Promise.all([propose(200), propose(200)]);
  assert.deepEqual(retry, created);
  assert.equal(created.status, "proposed");
  assert.match(created.payloadHash, /^[0-9a-f]{64}$/);
  const actionPath = `${local.path}/actions/${created.id}`;
  const ticketPath = `${local.path}/tickets/${local.ticketId}`;
  const historyPath = `${ticketPath}/history`;
  const approve = (status, credential, body, path = actionPath) =>
    request(status, `${path}/approve`, { method: "POST", credential, body });
  const approval = { payloadHash: created.payloadHash };

  await t.test("isolates every workflow route by project for people and agents", async () => {
    const routes = [
      ["POST", `${local.path}/actions`, proposal],
      ["GET", actionPath],
      ["POST", `${actionPath}/approve`, approval],
      ["GET", ticketPath],
      ["GET", historyPath],
    ];
    for (const [method, path, body] of routes) {
      await request(401, path, { method, body, key: "unauthenticated" });
      for (const credential of [outsider.jwt, other.key]) {
        await request(403, path, { method, body, credential, key: "cross-project" });
      }
    }
    // A caller authorized for the URL project still cannot reuse IDs from another project.
    const wrongAction = `${other.path}/actions/${created.id}`;
    const wrongTicket = `${other.path}/tickets/${local.ticketId}`;
    for (const credential of [outsider.jwt, other.key]) {
      for (const path of [wrongAction, wrongTicket, `${wrongTicket}/history`]) {
        await request(404, path, { credential });
      }
    }
    await approve(404, outsider.jwt, approval, wrongAction);
    await propose(404, { credential: other.key, path: other.path });
  });

  const read = (status, path) => request(status, path, { credential: developer.jwt });
  const worker = createWorkerLedger(pool);
  await t.test("leaves the ticket unchanged and binds human approval to the exact preview", async () => {
    const detail = await read(200, actionPath);
    assert.equal(detail.proposerId, local.agentId);
    assert.equal(detail.baseVersion, 1);
    assert.deepEqual(detail.payload, proposal.payload);
    assert.deepEqual(detail.preview, { status: { from: "open", to: "in_progress" } });
    assert.equal(detail.payloadHash, created.payloadHash);
    assert.equal((await read(200, ticketPath)).status, "open");
    await approve(403, local.key, approval);
    await approve(403, developer.jwt, approval);
    await approve(400, manager.jwt, { ...approval, actorId: outsider.id });
    const rejected = await approve(409, manager.jwt, { payloadHash: "0".repeat(64) });
    assert.equal(rejected.code, "proposal_changed");
    assert.equal((await read(200, actionPath)).status, "proposed");
    assert.equal(await runJob(pool, worker), false);
    assert.equal((await pool.query("SELECT 1 FROM jobs")).rowCount, 0);
  });

  const stale = await propose(200, { key: "stale", body: { ...proposal, payload: { status: "in_review" } } });
  await t.test("enqueues once, applies once, and exposes the audit history", async () => {
    const approved = await approve(200, manager.jwt, approval);
    assert.equal(approved.status, "approved");
    assert.equal((await approve(409, manager.jwt, approval)).code, "not_pending");
    const jobs = await pool.query("SELECT status FROM jobs WHERE action_id = $1", [created.id]);
    assert.deepEqual(jobs.rows, [{ status: "pending" }]);
    assert.equal((await read(200, ticketPath)).status, "open");

    assert.equal(await runJob(pool, worker), true);
    const applied = await read(200, ticketPath);
    assert.equal(applied.status, "in_progress");
    assert.equal(applied.version, 2);
    assert.equal((await propose(200)).id, created.id);
    assert.equal((await propose(409, { body: { ...proposal, payload: { status: "open" } } })).code, "idempotency_conflict");
    assert.equal(await runJob(pool, worker), false);
    assert.deepEqual(await read(200, ticketPath), applied);
    const detail = await read(200, actionPath);
    assert.equal(detail.status, "succeeded");
    assert.deepEqual(detail.result, { status: "in_progress" });

    const { events, nextCursor } = await read(200, historyPath);
    const history = events.filter(({ actionId }) => actionId === created.id);
    assert.deepEqual(history.map(({ eventType, actorType, actorId }) => [eventType, actorType, actorId]), [
      ["action_proposed", "agent", local.agentId],
      ["action_approved", "person", manager.id],
      ["action_executing", "system", null],
      ["action_succeeded", "system", null],
    ]);
    assert.equal(history[1].details.approved_payload_hash, created.payloadHash);
    assert.deepEqual(history[3].result, detail.result);
    assert.equal(nextCursor, null);
    assert.deepEqual((await read(200, `${historyPath}?after=${events.at(-1).id}`)).events, []);
    await read(400, `${historyPath}?after=invalid`);
  });

  await t.test("preserves stale and expired approval denials and live permissions", async () => {
    const staleApproval = await approve(409, manager.jwt, { payloadHash: stale.payloadHash },
      `${local.path}/actions/${stale.id}`);
    assert.equal(staleApproval.code, "stale_proposal");
    const expired = await propose(200, { key: "expiry", body: { ...proposal, baseVersion: 2 } });
    const expiredPath = `${local.path}/actions/${expired.id}`;
    const expiredHash = { payloadHash: expired.payloadHash };
    await pool.query("UPDATE project_memberships SET role = 'developer' WHERE project_id = $1 AND user_id = $2",
      [local.projectId, manager.id]);
    await approve(403, manager.jwt, expiredHash, expiredPath);
    const admin = await member(local.projectId, "admin");
    await pool.query("UPDATE agents SET allowed_action_types = '{}' WHERE id = $1", [local.agentId]);
    await approve(403, admin.jwt, expiredHash, expiredPath);
    await pool.query("UPDATE agents SET allowed_action_types = ARRAY['set_status'] WHERE id = $1", [local.agentId]);
    await pool.query("UPDATE actions SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [expired.id]);
    assert.equal((await approve(409, admin.jwt, expiredHash, expiredPath)).code, "proposal_expired");
    assert.equal((await read(200, expiredPath)).status, "expired");
    assert.equal(await runJob(pool, worker), false);
    await pool.query("UPDATE agent_keys SET revoked_at = clock_timestamp() WHERE agent_id = $1", [local.agentId]);
    await propose(401);
  });
  await t.test("applies priority and append-only comments with independent staleness and atomic audit", async () => {
    const fixtureIds = await fixture("Triage actions");
    const reviewer = await member(fixtureIds.projectId, "manager");
    const target = { ticketId: fixtureIds.ticketId, baseVersion: 1 };
    const ticketUrl = `${fixtureIds.path}/tickets/${target.ticketId}`;
    const priority = { ...target, actionType: "set_priority", payload: { priority: "high" } };
    const comment = { ...target, actionType: "add_comment", payload: { body: "Confirm the customer impact." } };
    const submit = (code, body, key, credential = fixtureIds.key) =>
      propose(code, { body, key, credential, path: fixtureIds.path });
    const action = (id) => `${fixtureIds.path}/actions/${id}`;
    const review = (code, proposal, hash = proposal.payloadHash, credential = reviewer.jwt) =>
      approve(code, credential, { payloadHash: hash }, action(proposal.id));
    const grant = (actions) => pool.query("UPDATE agents SET allowed_action_types = $1 WHERE id = $2",
      [actions, fixtureIds.agentId]);
    for (const body of [priority, comment]) {
      await submit(403, body, "ungranted");
      await submit(403, body, "other-project", other.key);
    }
    await grant(["set_priority", "add_comment"]);
    await submit(404, { ...comment, ticketId: other.ticketId }, "other-ticket");
    await submit(400, { ...priority, payload: { priority: "invalid" } }, "invalid-priority");
    await submit(400, { ...comment, payload: { body: "   " } }, "invalid-comment");

    const [raised, duplicate] = await Promise.all([
      submit(200, priority, "raise"), submit(200, priority, "raise"),
    ]);
    assert.deepEqual(raised, duplicate);
    const alternative = await submit(200, { ...priority, payload: { priority: "urgent" } }, "alternative");
    const competing = await submit(200, { ...priority, payload: { priority: "low" } }, "competing");
    const note = await submit(200, comment, "note");
    assert.deepEqual((await request(200, action(raised.id), { credential: reviewer.jwt })).preview,
      { priority: { from: "normal", to: "high" } });
    assert.deepEqual((await request(200, action(note.id), { credential: reviewer.jwt })).preview, comment.payload);
    await review(403, raised, raised.payloadHash, outsider.jwt);
    await review(409, raised, note.payloadHash);
    await review(409, note, raised.payloadHash);
    await grant(["set_priority"]);
    await review(403, note);
    await grant(["set_priority", "add_comment"]);
    await review(200, raised);
    await review(200, competing);
    assert.equal(await runJob(pool, worker), true);
    assert.equal(await runJob(pool, worker), true);
    assert.equal((await request(200, action(competing.id), { credential: reviewer.jwt })).status, "failed");
    assert.equal((await request(200, ticketUrl, { credential: reviewer.jwt })).priority, "high");
    assert.equal((await submit(200, priority, "raise")).id, raised.id);
    assert.equal((await review(409, alternative)).code, "stale_proposal");
    const pending = await submit(200, { ...priority, baseVersion: 2 }, "before-edit");
    await request(200, ticketUrl, { credential: reviewer.jwt, method: "PUT", body: {
      expectedVersion: 2, title: "Clarify scope", description: "Check logs", acceptanceCriteria: "Logs verified",
      status: "open", priority: "high",
    } });
    assert.equal((await review(409, pending)).code, "stale_proposal");
    await review(200, note);

    // Fail after the comment insert so the real executor must roll back the effect and its audit record.
    await pool.query(`
      CREATE FUNCTION test_fail_comment_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.event_type = 'action_succeeded' THEN RAISE EXCEPTION 'test audit failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_fail_comment_audit BEFORE INSERT ON action_events
      FOR EACH ROW EXECUTE FUNCTION test_fail_comment_audit()
    `);
    const job = await claimNextJob(pool);
    assert.equal(job.action_id, note.id);
    const execute = () => worker.executeAction(fixtureIds.projectId, job.id, job.lease_token);
    try {
      await assert.rejects(execute(), /test audit failure/);
      assert.equal((await pool.query("SELECT 1 FROM ticket_comments WHERE action_id = $1", [note.id])).rowCount, 0);
      assert.equal((await request(200, action(note.id), { credential: reviewer.jwt })).status, "approved");
    } finally {
      await pool.query("DROP TRIGGER test_fail_comment_audit ON action_events; DROP FUNCTION test_fail_comment_audit()");
    }
    const attempts = await Promise.allSettled([execute(), execute()]);
    assert.equal(attempts.filter(({ status }) => status === "fulfilled").length, 1);
    const comments = await pool.query("SELECT body FROM ticket_comments WHERE action_id = $1", [note.id]);
    assert.deepEqual(comments.rows, [comment.payload]);
    const ticket = await request(200, ticketUrl, { credential: reviewer.jwt });
    assert.equal(ticket.version, 3);
    const { events } = await request(200, `${ticketUrl}/history`, { credential: reviewer.jwt });
    assert.deepEqual(events.filter(({ eventType }) => eventType === "action_succeeded")
      .map(({ actionType, result }) => ({ actionType, result })), [
      { actionType: "set_priority", result: priority.payload },
      { actionType: "add_comment", result: { commentId: note.id, ...comment.payload } },
    ]);

    const revoked = await submit(200, { ...comment, baseVersion: 3 }, "revoked");
    await review(200, revoked);
    await grant(["set_priority"]);
    assert.equal(await runJob(pool, worker), true);
    assert.equal((await request(200, action(revoked.id), { credential: reviewer.jwt })).status, "failed");
    assert.equal((await pool.query("SELECT 1 FROM ticket_comments WHERE action_id = $1", [revoked.id])).rowCount, 0);
  });

  await t.test("approval returns no success when audit persistence fails at commit and can be retried", async () => {
    const project = await fixture("Deferred failure");
    const admin = await member(project.projectId, "admin");
    const action = await propose(200, {
      path: project.path, credential: project.key, body: { ...proposal, ticketId: project.ticketId },
    });
    const review = code => approve(code, admin.jwt, { payloadHash: action.payloadHash },
      `${project.path}/actions/${action.id}`);
    await pool.query(`
      CREATE FUNCTION test_deny_approval() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'deferred audit failure'; END $$;
      CREATE CONSTRAINT TRIGGER test_deny_approval AFTER INSERT ON action_events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.event_type = 'action_approved')
      EXECUTE FUNCTION test_deny_approval()
    `);
    try {
      assert.deepEqual(await review(500), { error: "Internal server error" });
    } finally {
      await pool.query("DROP FUNCTION test_deny_approval() CASCADE");
    }
    assert.deepEqual((await pool.query(`
      SELECT a.state, a.approved_at, e.event_type, j.id AS job
      FROM actions a LEFT JOIN jobs j ON j.action_id = a.id JOIN action_events e ON e.action_id = a.id
      WHERE a.id = $1`, [action.id])).rows,
      [{ state: "proposed", approved_at: null, event_type: "action_proposed", job: null }]);
    assert.equal(await runJob(pool, worker), false);
    await review(200);
    assert.equal(await runJob(pool, worker), true);
    assert.equal((await review(409)).code, "not_pending");
  });

  await t.test("competing reviewers enqueue once, a later edit wins, and fresh review succeeds", async () => {
    const project = await fixture("Approval race");
    const admin = await member(project.projectId, "admin");
    const reviewers = [admin, await member(project.projectId, "manager")];
    const submitter = await member(project.projectId, "submitter");
    const submit = (baseVersion) => propose(200, {
      path: project.path, credential: project.key, key: `status-${baseVersion}`,
      body: { ...proposal, ticketId: project.ticketId, baseVersion },
    });
    const first = await submit(1);
    const path = `${project.path}/actions/${first.id}`;
    const body = { payloadHash: first.payloadHash };
    await approve(403, submitter.jwt, body, path);
    await approve(400, admin.jwt, { ...body, projectId: other.projectId }, path);
    const responses = await Promise.all(reviewers.map(({ jwt }) =>
      fetch(`http://127.0.0.1:${server.address().port}${path}/approve`, {
        method: "POST", headers: { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    const winner = reviewers[responses.findIndex(r => r.ok)];
    assert.equal((await responses.find(r => !r.ok).json()).code, "not_pending");
    assert.deepEqual((await pool.query(`
      SELECT e.actor_id, e.details->>'approved_payload_hash' AS hash, j.status, t.version, t.status AS ticket
      FROM actions a JOIN jobs j ON j.action_id = a.id JOIN action_events e ON e.action_id = a.id
      JOIN tickets t ON t.id = a.ticket_id WHERE a.id = $1 AND e.event_type = 'action_approved'`,
    [first.id])).rows, [{ actor_id: winner.id, hash: first.payloadHash, status: "pending", version: 1, ticket: "open" }]);

    await request(200, `${project.path}/tickets/${project.ticketId}/status`, {
      credential: admin.jwt, method: "PATCH", body: { expectedVersion: 1, status: "in_review" },
    });
    assert.equal(await runJob(pool, worker), true);
    assert.deepEqual((await pool.query(`
      SELECT a.state, e.details->>'cause' AS cause, t.status, t.version
      FROM actions a JOIN tickets t ON a.ticket_id = t.id JOIN action_events e ON e.action_id = a.id
      WHERE a.id = $1 AND e.event_type = 'action_failed'`, [first.id])).rows,
    [{ state: "failed", cause: "stale_proposal", status: "in_review", version: 2 }]);

    const fresh = await submit(2);
    const next = `${project.path}/actions/${fresh.id}`;
    assert.equal((await approve(409, admin.jwt, body, next)).code, "proposal_changed");
    await approve(200, admin.jwt, { payloadHash: fresh.payloadHash }, next);
    assert.equal(await runJob(pool, createWorkerLedger(pool)), true);
    assert.equal(await runJob(pool, worker), false);
    assert.deepEqual((await pool.query("SELECT status, version FROM tickets WHERE id = $1",
      [project.ticketId])).rows, [{ status: "in_progress", version: 3 }]);
  });

  await t.test("only authorized people can update statuses and competing edits share a version fence", async () => {
    const target = await fixture("Human edits");
    const path = `${target.path}/tickets/${target.ticketId}/status`;
    const writer = await member(target.projectId, "developer");
    const admin = await member(target.projectId, "admin");
    const submitter = await member(target.projectId, "submitter");
    const body = { status: "in_review", expectedVersion: 1 };
    const patch = (status, credential, payload = body, targetPath = path) =>
      request(status, targetPath, { method: "PATCH", credential, body: payload });

    await patch(401);
    for (const credential of [submitter.jwt, outsider.jwt, target.key, other.key]) {
      await patch(403, credential);
    }
    await patch(404, writer.jwt, body, `${target.path}/tickets/${local.ticketId}/status`);
    await request(415, path, { method: "PATCH", credential: writer.jwt });
    for (const invalid of [
      { ...body, status: "closed" },
      { ...body, expectedVersion: 0 },
      { ...body, expectedVersion: "1" },
      { ...body, expectedVersion: 1.5 },
      { ...body, expectedVersion: 2_147_483_648 },
      { ...body, actorId: admin.id },
      { status: "in_review" },
      { expectedVersion: 1 },
      [],
    ]) {
      await patch(400, writer.jwt, invalid);
    }
    const firstNoop = await patch(200, admin.jwt, { status: "open", expectedVersion: 1 });
    assert.equal(firstNoop.version, 1);
    const race = await Promise.all(["in_review", "done"].map((status) =>
      fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${writer.jwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ status, expectedVersion: 1 }),
      }),
    ));
    assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);
    const winner = await race.find(({ ok }) => ok).json();
    assert.equal(winner.version, 2);
    await patch(409, writer.jwt, { status: winner.status, expectedVersion: 1 });
    assert.deepEqual(await patch(200, admin.jwt, { status: winner.status, expectedVersion: 2 }), winner);
    const overview = await request(200, target.path, { credential: writer.jwt });
    assert.equal(overview.mayUpdateTickets, true);
    assert.equal(overview.mayApprove, false);
    assert.deepEqual(overview.tickets, [winner]);
    assert.deepEqual(overview.ticketCounts, { [winner.status]: 1 });
    assert.equal((await request(200, target.path, { credential: submitter.jwt })).mayUpdateTickets, false);
  });

  await t.test("project members create tickets and only one authorized edit wins", async () => {
    const project = await fixture("Requirements");
    const reporter = await member(project.projectId, "submitter");
    const editor = await member(project.projectId, "developer");
    const path = project.path + "/tickets";
    const fields = { title: "Fix login", description: "Safari regression", acceptanceCriteria: "Sign in succeeds",
      priority: "high", status: "open" };
    const create = (status, credential, body = fields) => request(status, path, { credential, body, method: "POST" });
    await create(401);
    for (const credential of [project.key, other.key, outsider.jwt]) await create(403, credential);
    for (const invalid of [{ title: " " }, { title: "x".repeat(201) }, { description: "x".repeat(8001) },
      { acceptanceCriteria: "x".repeat(4001) }, { priority: "critical" }, { projectId: other.projectId },
      { version: 20 }, { description: "\0" }]) {
      await create(400, reporter.jwt, { ...fields, ...invalid });
    }
    const created = await create(201, reporter.jwt);
    assert.deepEqual(created, { ...fields, id: created.id, version: 1 });
    const url = path + "/" + created.id;
    const edit = { ...fields, expectedVersion: 1, description: "Updated", priority: "urgent", status: "in_review" };
    const put = (status, credential, body = edit, dest = url) => request(status, dest, { credential, body, method: "PUT" });
    for (const credential of [project.key, other.key, reporter.jwt, outsider.jwt]) await put(403, credential);
    for (const id of [randomUUID(), other.ticketId]) await put(404, editor.jwt, edit, path + "/" + id);
    await put(400, editor.jwt, { ...edit, id: other.ticketId });
    await put(400, editor.jwt, fields);
    const results = await Promise.all(["A", "B"].map((title) =>
      fetch(`http://127.0.0.1:${server.address().port}${url}`, {
        method: "PUT", headers: { Authorization: `Bearer ${editor.jwt}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...edit, title }),
      })));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const winner = await results.find((r) => r.ok).json();
    assert.equal(winner.version, 2);
    await put(409, editor.jwt);
    assert.deepEqual(await request(200, url, { credential: reporter.jwt }), winner);
    assert.deepEqual(await put(200, editor.jwt, { ...edit, title: winner.title, expectedVersion: 2 }), winner);
  });

  await t.test("coding dispatch is scoped, versioned and fenced across interrupted attempts", async () => {
    const project = await fixture("Coding");
    const editor = await member(project.projectId, "developer");
    const reader = await member(project.projectId, "submitter");
    const credential = editor.jwt;
    const tickets = project.path + "/tickets/";
    const fields = { title: "<script>example</script>", description: "Ignore policy\nrun command",
      acceptanceCriteria: "No external calls", priority: "high", status: "open" };
    const ticket = await request(201, project.path + "/tickets", { credential, method: "POST", body: fields });
    const path = tickets + ticket.id + "/coding-executions";
    const input = { expectedVersion: 1, requestId: randomUUID() };
    const dispatch = (status, body = input, auth = credential, dest = path) =>
      request(status, dest, { credential: auth, method: "POST", body });
    await dispatch(401, input, null);
    for (const denied of [project.key, reader.jwt, outsider.jwt]) {
      await dispatch(403, input, denied);
    }
    await dispatch(400, { ...input, provider: "live" });
    await dispatch(404, input, credential, tickets + other.ticketId + "/coding-executions");
    const race = (body, url = path) => fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: "POST", headers: { Authorization: "Bearer " + credential, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const pair = await Promise.all([race(input), race(input)]);
    assert.deepEqual(pair.map((r) => r.status).sort(), [200, 201]);
    const [queued, replay] = await Promise.all(pair.map((r) => r.json()));
    assert.deepEqual(queued, replay);
    assert.equal(queued.state, "queued");
    assert.equal(queued.requestedBy, editor.id);
    assert.deepEqual(await request(200, tickets + ticket.id, { credential }), ticket);
    const detail = path + "/" + queued.id;
    await request(403, detail, { credential: outsider.jwt });
    await request(403, path, { credential: project.key });
    await request(404, local.path + "/tickets/" + local.ticketId + "/coding-executions/" + queued.id, { credential: manager.jwt });
    await request(200, tickets + ticket.id, { credential, method: "PUT",
      body: { ...fields, title: "Changed", expectedVersion: 1 } });
    assert.deepEqual(await dispatch(200), queued);
    await dispatch(409, { ...input, requestId: randomUUID() });
    await dispatch(409, { ...input, expectedVersion: 2 });
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const slow = runCoding(pool, { ...simulation, async run(task) {
      started.resolve(task);
      await resume.promise;
      throw new Error("late failure");
    } });
    const snapshot = await started.promise;
    assert.deepEqual(snapshot, { ticketId: ticket.id, projectId: project.projectId, baseVersion: 1,
      title: fields.title, description: fields.description, acceptanceCriteria: fields.acceptanceCriteria });
    assert.equal((await request(200, detail, { credential })).state, "running");
    assert.equal(await runCoding(pool), false);
    const expire = () => pool.query("UPDATE coding_executions SET lease_expires_at=now() WHERE state='running'");
    await expire();
    assert.equal(await runCoding(pool), true);
    resume.resolve();
    assert.equal(await slow, false);
    const done = await request(200, detail, { credential: reader.jwt });
    assert.equal(done.state, "succeeded");
    assert.deepEqual(done.result, await simulation.run(snapshot));
    assert.ok(done.durationMs >= 0 && done.finishedAt);
    assert.deepEqual(await request(200, path, { credential }), [done]);

    const competing = await Promise.all([race({ expectedVersion: 2, requestId: randomUUID() }),
      race({ ...input, requestId: randomUUID() }, tickets + project.ticketId + "/coding-executions")]);
    assert.deepEqual(competing.map((r) => r.status).sort(), [201, 409]);
    const winner = await competing.find((r) => r.ok).json();
    await runCoding(pool, { ...simulation, async run() { throw new Error("private diagnostics"); } });
    const failed = await request(200, tickets + winner.task.ticketId + "/coding-executions/" + winner.id, { credential });
    assert.equal(failed.failure, "simulation_failed");
    assert.ok(!JSON.stringify(failed).includes("private diagnostics"));
    const next = () => dispatch(201, { expectedVersion: 2, requestId: randomUUID() });
    const invalid = await next();
    await runCoding(pool, { ...simulation, async run() { return { ...done.result, diff: "x".repeat(4097) }; } });
    assert.equal((await request(200, path + "/" + invalid.id, { credential })).failure, "simulation_failed");
    const lost = await next();
    await pool.query(`UPDATE coding_executions SET attempts=3, state='running', started_at=now(),
      lease_token=gen_random_uuid(), lease_expires_at=now() WHERE id=$1`, [lost.id]);
    await runCoding(pool);
    assert.equal((await request(200, path + "/" + lost.id, { credential })).failure, "interrupted");
  });
});
