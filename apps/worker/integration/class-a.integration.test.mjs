import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { setTimeout } from "node:timers/promises";
import test from "node:test";

import { claimNextJob, DefaultLedgerService, retryJob } from "@jekro/ledger";
import { Pool } from "pg";

import { lockTicketVersionForApproval } from "../../api/src/approval-target.ts";
import { createWorkerLedger, runJob, setStatus } from "../src/run-job.ts";

test("Class A worker on PostgreSQL", async (t) => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
  assert.equal(url.pathname, "/jekro_test");
  const pool = new Pool({ connectionString: url.href });
  t.after(async () => {
    try {
      await pool.query("DROP FUNCTION IF EXISTS test_fail_success_audit() CASCADE");
      await pool.query("TRUNCATE action_events, jobs, actions, agents, tickets, projects CASCADE");
    } finally {
      await pool.end();
    }
  });

  const ledger = createWorkerLedger(pool);
  // Drive the ledger directly to exercise worker-specific failures with the
  // production executor.
  const proposerFor = (definition) => new DefaultLedgerService(
    pool,
    { async authorizeApproval() {} },
    lockTicketVersionForApproval,
    new Map([["set_status", definition]]),
    async () => false,
  );
  const proposer = proposerFor(setStatus);
  async function createTarget() {
    const { rows: [ids] } = await pool.query(`
      WITH project AS (INSERT INTO projects (name) VALUES ('Worker integration') RETURNING id),
      agent AS (
        INSERT INTO agents (project_id, name, allowed_action_types)
        SELECT id, 'Agent', ARRAY['set_status'] FROM project RETURNING id
      ), ticket AS (
        INSERT INTO tickets (project_id, title) SELECT id, 'Ticket' FROM project RETURNING id
      )
      SELECT project.id AS "projectId", agent.id AS "agentId", ticket.id AS "targetId"
      FROM project, agent, ticket`);
    return ids;
  }
  const proposalInput = (ids, payload) => ({
    ...ids, baseVersion: 1, actionType: "set_status", idempotencyKey: randomUUID(),
    payload, preview: { before: "open", after: payload?.status ?? null },
  });
  async function enqueue(maxAttempts = 5, {
    service = proposer, payload = { status: "in_progress" },
  } = {}) {
    const ids = await createTarget();
    const action = await service.proposeAction(proposalInput(ids, payload));
    await service.approveAction(action.id, {
      projectId: ids.projectId, approvedPayloadHash: action.payloadHash,
      actorType: "person", actorId: "integration-reviewer",
    });
    const { rows: [job] } = await pool.query(
      "UPDATE jobs SET max_attempts = $2 WHERE action_id = $1 RETURNING id", [action.id, maxAttempts],
    );
    return { ...ids, actionId: action.id, jobId: job.id };
  }
  async function snapshot({ actionId }) {
    const { rows: [record] } = await pool.query(`
      SELECT a.state, a.result, a.result_version, j.status AS job, j.attempts,
             j.lease_token, j.lease_expires_at, t.status AS ticket, t.version
      FROM actions a JOIN jobs j ON j.action_id = a.id JOIN tickets t ON t.id = a.ticket_id
      WHERE a.id = $1`, [actionId]);
    return record;
  }
  async function events({ actionId }) {
    return (await pool.query(
      "SELECT event_type, to_state, details FROM action_events WHERE action_id = $1 ORDER BY id", [actionId],
    )).rows;
  }
  const execute = ({ project_id, id, lease_token }) => ledger.executeAction(project_id, id, lease_token);

  await t.test("concurrent claims and duplicate delivery commit one effect and its evidence", async () => {
    const fixture = await enqueue();
    const workers = await Promise.all([claimNextJob(pool), claimNextJob(pool)]);
    const jobs = workers.filter(Boolean);
    assert.equal(jobs.length, 1);
    const [job] = jobs;
    assert.equal(job.id, fixture.jobId);
    await assert.rejects(ledger.executeAction(randomUUID(), job.id, job.lease_token), /lease lost/);

    const executions = await Promise.allSettled([execute(job), execute(job)]);
    const successes = executions.filter(({ status }) => status === "fulfilled");
    assert.equal(successes.length, 1);
    assert.equal(successes[0].value.status, "succeeded");
    assert.equal(executions.find(({ status }) => status === "rejected").reason.message,
      "Execution job not found or lease lost");
    assert.equal(await retryJob(pool, job.id, job.lease_token), false);
    assert.deepEqual(await snapshot(fixture), {
      state: "succeeded", result: { status: "in_progress" }, result_version: 2,
      job: "completed", attempts: 1, lease_token: null, lease_expires_at: null,
      ticket: "in_progress", version: 2,
    });
    assert.deepEqual((await events(fixture)).map(({ event_type }) => event_type),
      ["action_proposed", "action_approved", "action_executing", "action_succeeded"]);
  });

  await t.test("losing the execution result after commit cannot schedule a second effect", async () => {
    const fixture = await enqueue();
    let committed;
    const interrupted = {
      async executeAction(...args) {
        committed = await ledger.executeAction(...args);
        throw new Error("Worker lost the result after commit");
      },
    };
    assert.equal(await runJob(pool, interrupted), true);
    assert.equal(committed.status, "succeeded");
    assert.equal(await runJob(pool, createWorkerLedger(pool)), false);
    const record = await snapshot(fixture);
    assert.equal(record.job, "completed");
    assert.equal(record.attempts, 1);
    assert.equal(record.version, 2);
    assert.equal(record.ticket, "in_progress");
    assert.deepEqual((await events(fixture)).map(e => e.event_type),
      ["action_proposed", "action_approved", "action_executing", "action_succeeded"]);
  });

  await t.test("a job and live token cannot authorize a pending, rejected or expired proposal", async () => {
    for (const state of ["proposed", "rejected", "expired"]) {
      const ids = await createTarget();
      const action = await proposer.proposeAction(proposalInput(ids, { status: "in_progress" }));
      // Construct inconsistent persisted data that the public API cannot create.
      await pool.query("UPDATE actions SET state = $2 WHERE id = $1", [action.id, state]);
      const { rows: [job] } = await pool.query(`
        INSERT INTO jobs (action_id, status, lease_token, lease_expires_at)
        VALUES ($1, 'running', gen_random_uuid(), now() + interval '1 minute') RETURNING id, lease_token`,
      [action.id]);
      await assert.rejects(ledger.executeAction(ids.projectId, job.id, job.lease_token), /not an approved/);
      const record = await snapshot({ actionId: action.id });
      assert.equal(record.state, state);
      assert.equal(record.version, 1);
      assert.equal(record.ticket, "open");
      assert.deepEqual((await events({ actionId: action.id })).map(e => e.event_type), ["action_proposed"]);
    }
  });

  await t.test("a queued action cannot borrow another agent's scope", async () => {
    const fixture = await enqueue();
    const { rows: [replacement] } = await pool.query(
      "INSERT INTO agents (project_id, name, allowed_action_types) VALUES ($1, 'Other', ARRAY['set_status']) RETURNING id",
      [fixture.projectId],
    );
    await pool.query("UPDATE agents SET is_active = false WHERE id = $1", [fixture.agentId]);
    await pool.query("UPDATE actions SET proposed_by_agent_id = $1 WHERE id = $2", [replacement.id, fixture.actionId]);
    assert.equal(await runJob(pool, ledger), true);
    const record = await snapshot(fixture);
    assert.equal(record.state, "failed");
    assert.equal(record.job, "completed");
    assert.equal(record.ticket, "open");
    assert.equal(record.version, 1);
    assert.equal((await events(fixture)).at(-1).details.cause, "proposal_changed");
  });

  await t.test("rejects invalid proposals without creating actions, audit events or jobs", async () => {
    const ids = await createTarget();
    for (const payload of [null, [], {}, { status: "invalid_status" }, { status: "done" }]) {
      await assert.rejects(proposer.proposeAction(proposalInput(ids, payload)), /Invalid action payload/);
    }
    const { rows: [counts] } = await pool.query(`
      SELECT (SELECT count(*)::int FROM actions WHERE project_id = $1) AS actions,
             (SELECT count(*)::int FROM action_events e JOIN actions a ON a.id = e.action_id
              WHERE a.project_id = $1) AS events,
             (SELECT count(*)::int FROM jobs j JOIN actions a ON a.id = j.action_id
              WHERE a.project_id = $1) AS jobs`, [ids.projectId]);
    assert.deepEqual(counts, { actions: 0, events: 0, jobs: 0 });
  });

  await t.test("fails an approved historical invalid payload on its first claim", async () => {
    // Model an older producer that allowed the payload and genuinely approved its hash.
    const service = proposerFor({ ...setStatus, validatePayload: () => true });
    const fixture = await enqueue(5, { service, payload: { status: "invalid_status" } });
    assert.equal(await runJob(pool, ledger), true);
    assert.equal(await runJob(pool, ledger), false);
    assert.deepEqual(await snapshot(fixture), {
      state: "failed", result: null, result_version: null, job: "completed", attempts: 1,
      lease_token: null, lease_expires_at: null, ticket: "open", version: 1,
    });
    const history = await events(fixture);
    assert.deepEqual(history.map(({ event_type }) => event_type),
      ["action_proposed", "action_approved", "action_executing", "action_failed"]);
    assert.deepEqual(history.at(-1).details, { cause: "invalid_payload" });
  });

  async function failSuccessAudit(t) {
    await pool.query(`
      CREATE FUNCTION test_fail_success_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Injected audit write failure';
      END;
      $$;
      CREATE CONSTRAINT TRIGGER test_fail_success_audit AFTER INSERT ON action_events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.event_type = 'action_succeeded')
      EXECUTE FUNCTION test_fail_success_audit()
    `);
    t.after(() => pool.query("DROP FUNCTION IF EXISTS test_fail_success_audit() CASCADE"));
  }

  await t.test("an audit failure at commit rolls back the effect, result and state before retry", async (t) => {
    const fixture = await enqueue();
    await failSuccessAudit(t);
    assert.equal(await runJob(pool, ledger), true);
    assert.deepEqual(await snapshot(fixture), {
      state: "approved", result: null, result_version: null, job: "pending", attempts: 1,
      lease_token: null, lease_expires_at: null, ticket: "open", version: 1,
    });
    assert.deepEqual((await events(fixture)).map(({ event_type }) => event_type),
      ["action_proposed", "action_approved", "job_attempt_failed"]);
    await pool.query("DROP FUNCTION test_fail_success_audit() CASCADE");
    await pool.query("UPDATE jobs SET available_at = clock_timestamp() WHERE id = $1", [fixture.jobId]);
    assert.equal(await runJob(pool, ledger), true);
    const recovered = await snapshot(fixture);
    assert.equal(recovered.attempts, 2);
    assert.equal(recovered.state, "succeeded");
    assert.equal(recovered.version, 2);
  });

  await t.test("an abandoned claim waits for backoff and fences both expired and superseded leases", async () => {
    const fixture = await enqueue();
    const abandoned = await claimNextJob(pool);
    // Pin the lease to DB time. A first attempt gets a one-second recovery delay.
    await pool.query("UPDATE jobs SET lease_expires_at = clock_timestamp() WHERE id = $1", [abandoned.id]);
    await assert.rejects(execute(abandoned), /lease lost/);
    assert.equal(await retryJob(pool, abandoned.id, abandoned.lease_token), false);
    assert.equal(await claimNextJob(pool), null);

    await pool.query("UPDATE jobs SET lease_expires_at = clock_timestamp() - interval '2 seconds' WHERE id = $1",
      [abandoned.id]);
    const replacement = await claimNextJob(pool);
    assert.equal(replacement.id, abandoned.id);
    assert.notEqual(replacement.lease_token, abandoned.lease_token);
    await assert.rejects(execute(abandoned), /lease lost/);
    assert.equal(await retryJob(pool, abandoned.id, abandoned.lease_token), false);
    assert.equal((await snapshot(fixture)).version, 1);
    assert.equal((await execute(replacement)).status, "succeeded");
    assert.equal((await snapshot(fixture)).version, 2);
  });

  await t.test("bounds exponential backoff and dead-letters exhausted work once", async (t) => {
    const fixture = await enqueue(9);
    await failSuccessAudit(t);
    for (const delay of [1, 2, 4, 8, 16, 32, 60, 60, 60]) {
      await pool.query("UPDATE jobs SET available_at = clock_timestamp() WHERE id = $1", [fixture.jobId]);
      const before = (await pool.query("SELECT clock_timestamp() AS now")).rows[0].now;
      assert.equal(await runJob(pool, ledger), true);
      const { rows: [time] } = await pool.query(
        "SELECT available_at, clock_timestamp() AS now FROM jobs WHERE id = $1", [fixture.jobId],
      );
      assert.ok(time.available_at - before >= delay * 1_000);
      assert.ok(time.available_at - time.now <= delay * 1_000);
    }
    assert.equal(await claimNextJob(pool), null);
    assert.equal(await runJob(pool, ledger), false);
    assert.equal(await runJob(pool, ledger), false);
    assert.deepEqual(await snapshot(fixture), {
      state: "needs_review", result: null, result_version: null, job: "dead_letter", attempts: 9,
      lease_token: null, lease_expires_at: null, ticket: "open", version: 1,
    });
    const history = await events(fixture);
    assert.deepEqual(history.slice(2, -1).map(({ event_type, details }) => [event_type, details.attempt]),
      Array.from({ length: 9 }, (_, index) => ["job_attempt_failed", index + 1]));
    assert.deepEqual(history.at(-1), {
      event_type: "job_dead_lettered", to_state: "needs_review",
      details: { attempts: 9, max_attempts: 9, job_id: fixture.jobId, reason: "retry_budget_exhausted" },
    });
  });

  await t.test("execution rejects revoked scope, inactive agents and stale targets", async () => {
    for (const cause of ["scope_changed", "agent_revoked", "stale_proposal"]) {
      const fixture = await enqueue();
      if (cause === "scope_changed") {
        await pool.query("UPDATE agents SET allowed_action_types = '{}' WHERE id = $1", [fixture.agentId]);
      } else if (cause === "agent_revoked") {
        await pool.query("UPDATE agents SET is_active = false WHERE id = $1", [fixture.agentId]);
      } else {
        await pool.query("UPDATE tickets SET version = version + 1 WHERE id = $1", [fixture.targetId]);
      }
      assert.equal(await runJob(pool, ledger), true);
      const result = await snapshot(fixture);
      assert.equal(result.state, "failed");
      assert.equal(result.job, "completed");
      assert.equal(result.result, null);
      assert.equal(result.ticket, "open");
      assert.deepEqual((await events(fixture)).at(-1).details, { cause });
    }
  });

  const interruptionScenarios = [
    ["SIGKILL", "a killed worker rolls back an in-flight effect and another worker recovers it"],
    ["SIGTERM", "a terminating worker drains its in-flight effect"],
  ];
  for (const [signal, description] of interruptionScenarios) {
    await t.test(description, async () => {
      const fixture = await enqueue();
      const blocker = await pool.connect();
      const lockKey = 833001;
      await blocker.query("SELECT pg_advisory_lock($1)", [lockKey]);
      const workerUrl = new URL(url);
      workerUrl.searchParams.set("application_name", "jekro_crash_test_worker");
      let worker;
      let exited;
      let unlocked = false;
      const waitFor = async (predicate) => {
        const deadline = Date.now() + 5_000;
        while (!await predicate()) {
          assert.ok(Date.now() < deadline, "Timed out waiting for worker database state");
          await setTimeout(25);
        }
      };
      const workerSessions = async () => (await pool.query(`
        SELECT wait_event FROM pg_stat_activity WHERE application_name = $1`,
      ["jekro_crash_test_worker"])).rows;
      try {
        await pool.query(`
          CREATE FUNCTION test_fail_success_audit() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            PERFORM pg_advisory_xact_lock(833001);
            RETURN NEW;
          END;
          $$;
          CREATE TRIGGER test_fail_success_audit BEFORE INSERT ON action_events
          FOR EACH ROW WHEN (NEW.event_type = 'action_succeeded')
          EXECUTE FUNCTION test_fail_success_audit()
        `);
        worker = spawn(process.execPath, [fileURLToPath(new URL("../src/index.ts", import.meta.url))], {
          env: { ...process.env, DATABASE_URL: workerUrl.href },
          stdio: "ignore",
        });
        exited = once(worker, "exit");
        await waitFor(async () => (await workerSessions()).some(({ wait_event }) => wait_event === "advisory"));
        assert.equal((await snapshot(fixture)).ticket, "open");
        worker.kill(signal);
        if (signal === "SIGTERM") {
          await blocker.query("SELECT pg_advisory_unlock($1)", [lockKey]);
          unlocked = true;
        }
        assert.deepEqual(await exited, signal === "SIGTERM" ? [0, null] : [null, "SIGKILL"]);
      } finally {
        if (worker?.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
        if (exited) await exited;
        if (!unlocked) await blocker.query("SELECT pg_advisory_unlock($1)", [lockKey]);
        blocker.release();
        await waitFor(async () => (await workerSessions()).length === 0);
        await pool.query("DROP FUNCTION IF EXISTS test_fail_success_audit() CASCADE");
      }
      const abandoned = await snapshot(fixture);
      if (signal === "SIGTERM") {
        assert.equal(abandoned.ticket, "in_progress");
        assert.equal(abandoned.state, "succeeded");
        assert.equal(abandoned.job, "completed");
        assert.equal(abandoned.attempts, 1);
        assert.equal(abandoned.version, 2);
        assert.equal(await runJob(pool, ledger), false);
        return;
      }
      assert.equal(abandoned.ticket, "open");
      assert.equal(abandoned.state, "approved");
      assert.equal(abandoned.result, null);
      assert.equal(abandoned.job, "running");
      assert.equal((await events(fixture)).length, 2);
      await pool.query("UPDATE jobs SET lease_expires_at = clock_timestamp() - interval '2 seconds' WHERE id = $1",
        [fixture.jobId]);
      assert.equal(await runJob(pool, ledger), true);
      const recovered = await snapshot(fixture);
      assert.equal(recovered.state, "succeeded");
      assert.equal(recovered.job, "completed");
      assert.equal(recovered.attempts, 2);
      assert.equal(recovered.version, 2);
    });
  }

  await t.test("the worker entry point executes only Class A and preserves outcome_unknown", async () => {
    const internal = await enqueue();
    const external = await enqueue(1);
    await pool.query(`UPDATE actions SET execution_class = 'requires_reconciliation',
      state = 'outcome_unknown' WHERE id = $1`, [external.actionId]);
    await pool.query("UPDATE jobs SET attempts = max_attempts WHERE id = $1", [external.jobId]);
    const worker = spawn(process.execPath, [fileURLToPath(new URL("../src/index.ts", import.meta.url))], {
      env: { ...process.env, DATABASE_URL: url.href },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const exited = once(worker, "exit");
    let errors = "";
    worker.stderr.setEncoding("utf8");
    worker.stderr.on("data", (chunk) => { errors += chunk; });
    try {
      const deadline = Date.now() + 5_000;
      while ((await snapshot(internal)).job !== "completed" && worker.exitCode === null && Date.now() < deadline) {
        await setTimeout(25);
      }
      assert.equal((await snapshot(internal)).state, "succeeded", errors);
      assert.equal((await snapshot(external)).state, "outcome_unknown");
      assert.equal((await snapshot(external)).job, "pending");
    } finally {
      worker.kill("SIGTERM");
      const [code, signal] = await exited;
      assert.deepEqual([code, signal], [0, null], errors);
    }
  });
});
