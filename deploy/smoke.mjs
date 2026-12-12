import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const base = `http://127.0.0.1:${process.env.JEKRO_HTTP_PORT ?? 8080}`;
const composeOptions = process.argv.slice(2);
const restart = composeOptions.length > 0;
let token;

async function request(path, expected = 200, body) {
  const response = await fetch(`${base}/api${path}`, {
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { "Content-Type": "application/json" }),
    },
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  assert.equal(response.status, expected, path);
  return response.json();
}

async function waitFor(check, description) {
  const deadline = Date.now() + 30_000;
  do {
    if (await check()) return;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

const frontend = await fetch(base, { signal: AbortSignal.timeout(4000) });
assert.equal(frontend.status, 200);
assert.match(frontend.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
assert.match(await frontend.text(), /<title>Jekro\b[^<]*<\/title>/i);
assert.deepEqual(await request("/readyz"), { status: "ready" });
const session = await request("/demo/session", 201, {});
token = session.token;
const project = `/projects/${session.projectId}`;
const overview = await request(project);
const original = overview.tickets.find(({ status }) => status === "open");
assert.ok(original);
const ticket = `${project}/tickets/${original.id}`;
const detail = await request(ticket);
assert.ok(detail.description && detail.acceptanceCriteria);
assert.deepEqual(detail, { ...original, description: detail.description, acceptanceCriteria: detail.acceptanceCriteria });
const proposal = await request(`${ticket}/run-demo-agent`, 200, { expectedVersion: original.version });
await request(`${project}/actions/${proposal.id}/approve`, 200, { payloadHash: proposal.payloadHash });
await waitFor(async () => (await request(`${project}/actions/${proposal.id}`)).status === "succeeded", "worker execution");

async function assertEffect() {
  assert.deepEqual(await request(ticket), { ...detail, status: "in_progress", version: original.version + 1 });
  const workflow = await request(`${ticket}/agent-workflow`);
  assert.equal(workflow.proposals.find(({ id }) => id === proposal.id)?.jobStatus, "completed");
}

await assertEffect();
if (restart) {
  execFileSync("docker", ["compose", ...composeOptions, "restart", "api", "worker"], { stdio: "inherit" });
  await waitFor(async () => (await request("/readyz").catch(() => null))?.status === "ready", "readiness after restart");
  await assertEffect();
}

await request("/demo/reset", 201, {});
await request(project, 401);
console.log(`Production smoke passed${restart ? " including persistence across service restarts" : ""}.`);
