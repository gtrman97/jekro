import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { runTriage, triageGrants } from "../apps/worker/src/triage.ts";

const database = new URL(process.env.DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname));
assert.equal(database.pathname, "/jekro_acceptance");
const port = Number(process.env.PORT ?? 3118);
const api = "http://127.0.0.1:" + port;
const env = { ...process.env, HOST: "127.0.0.1", PORT: String(port), JEKRO_TELEMETRY: "true",
  JEKRO_ACCOUNTS_ENABLED: "true", JEKRO_JWT_SECRET: randomBytes(32).toString("hex") };
const processes = [];
const records = [];
let token;

async function request(path, body, status = 200, method = body ? "POST" : "GET") {
  const response = await fetch(api + path, {
    method, signal: AbortSignal.timeout(10000), redirect: "error",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, method + " " + path);
  if (status !== 204) return response.json();
}

async function launch() {
  for (const service of ["api", "worker"]) {
    const child = spawn(process.execPath, ["apps/" + service + "/src/index.ts"], { env, stdio: ["ignore", "pipe", "inherit"] });
    const closed = once(child, "close");
    processes.push({ child, closed });
    const ready = Promise.withResolvers();
    createInterface({ input: child.stdout }).on("line", line => {
      const record = JSON.parse(line);
      records.push(record);
      if (record.event === (service === "api" ? "api_listening" : "worker_heartbeat")) ready.resolve();
    });
    await Promise.race([ready.promise, closed.then(() => { throw new Error(service + " exited"); }),
      delay(15000, null, { ref: false }).then(() => { throw new Error(service + " startup timed out"); })]);
  }
  await request("/readyz");
}

async function stop() {
  await Promise.all(processes.splice(0).map(async ({ child, closed }) => {
    child.kill("SIGTERM");
    await closed;
  }));
}

try {
  await launch();
  const credentials = { username: randomUUID(), password: randomBytes(24).toString("hex") };
  await request("/auth/register", credentials, 201);
  token = (await request("/auth/login", credentials)).token;
  const { id: projectId } = await request("/projects", { name: "Acceptance" }, 201);
  const project = "/projects/" + projectId;
  const agent = await request(project + "/agents", { name: "Triage", allowedActions: triageGrants }, 201);
  const keys = project + "/agents/" + agent.id + "/keys";
  const issued = await request(keys, {}, 201);
  const snapshots = [];
  for (const decision of ["approve", "reject"]) {
    const { id: ticketId } = await request(project + "/tickets", {
      title: "Safari " + decision, assignee: { kind: "agent", id: agent.id },
    }, 201);
    const ticket = project + "/tickets/" + ticketId;
    const run = () => runTriage({ projectId, ticketId, baseVersion: 1 }, { api, key: issued.key });
    const actions = await run();
    const { proposals } = await request(project + "/actions?state=proposed");
    assert.deepEqual(proposals.map(p => p.id), [actions.closure]);
    const close = project + "/actions/" + actions.closure;
    const hash = { payloadHash: proposals[0].payloadHash };
    await request(close + "/" + decision, hash);
    await request(close + "/" + decision, hash, 409);
    const approved = decision === "approve";
    for (let attempt = 0; attempt < 50 && (await request(close)).status === "approved"; attempt++) await delay(200);
    assert.equal((await request(close)).status, approved ? "succeeded" : "rejected");
    const read = async () => ({ detail: await request(ticket), history: await request(ticket + "/history") });
    const snapshot = await read();
    const { detail, history: { events } } = snapshot;
    assert.deepEqual([detail.status, detail.priority, detail.version, events.length],
      approved ? ["done", "high", 3, 12] : ["open", "high", 2, 10]);
    assert.equal(events.filter(e => e.actorType === "policy" && e.details.policy_rule_version === "1").length, 2);
    snapshots.push({ read, snapshot, actions, run });
    console.log(decision, detail.status, detail.priority, detail.version, events.length);
  }
  await stop();
  await launch();
  for (const { read, snapshot, actions, run } of snapshots) {
    assert.deepEqual(await run(), actions);
    assert.deepEqual(await read(), snapshot);
    const spans = records.filter(r => r.event === "action_span" && r.action_id === actions.comment);
    assert.equal(new Set(spans.map(s => s.trace_id)).size, 1);
    assert.deepEqual(spans.map(s => s.name).sort(), ["action.approve", "action.execute", "action.propose"]);
  }
  await request(keys + "/" + issued.id, undefined, 204, "DELETE");
  assert.ok(records.some(r => r.event === "ledger_metrics"));
  console.log("Restart, replay, ticket history, policy traces and metrics verified.");
} finally {
  await stop();
}
