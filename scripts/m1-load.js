import http from "k6/http";
import { check, fail, sleep } from "k6";
import { Trend } from "k6/metrics";

const origin = "http://127.0.0.1:3119";
const timings = {};
for (const operation of ["list", "read", "create", "update", "proposal", "approval"]) {
  timings[operation] = new Trend(operation + "_ms", true);
}

// Stay below the existing per-peer and per-agent request limits.
export const options = {
  scenarios: { tickets: { executor: "per-vu-iterations", vus: 50, iterations: 3, maxDuration: "90s" } },
  thresholds: { checks: ["rate==1"], http_req_failed: ["rate==0"], iterations: ["count==150"] },
  maxRedirects: 0,
};

function send(operation, path, credential, body, status = 200, method = body ? "POST" : "GET", key) {
  const headers = { "Content-Type": "application/json" };
  if (credential) headers.Authorization = "Bearer " + credential;
  if (key) headers["Idempotency-Key"] = key;
  const response = http.request(method, origin + path, body ? JSON.stringify(body) : null,
    { headers, tags: { name: operation }, timeout: "10s" });
  if (!check(response, { [operation]: r => r.status === status })) fail(operation + " HTTP " + response.status);
  if (timings[operation]) timings[operation].add(response.timings.duration);
  if (status !== 204) return response.json();
}

export function setup() {
  if (__ENV.JEKRO_DISPOSABLE !== "true") fail("Use a disposable API and database only");
  const { token } = send("register", "/auth/register", null, {
    username: "load_" + Date.now(), password: crypto.randomUUID(),
  }, 201);
  const project = "/projects/" + send("project", "/projects", token, { name: "Local load" }, 201).id;
  const agent = send("agent", project + "/agents", token, { name: "Test", allowedActions: ["close_ticket"] }, 201);
  const keys = project + "/agents/" + agent.id + "/keys";
  const issued = send("issue", keys, token, {}, 201);
  return { token, project, key: issued.key, revoke: keys + "/" + issued.id };
}

export default function ({ token, project, key }) {
  const tickets = project + "/tickets";
  const ticket = send("create", tickets, token, { title: "Test " + __VU + "-" + __ITER }, 201);
  const target = tickets + "/" + ticket.id;
  send("list", project, token);
  send("read", target, token);
  const updated = send("update", target + "/status", token,
    { expectedVersion: ticket.version, status: "in_progress" }, 200, "PATCH");
  if (__ITER === 0) {
    const actions = project + "/actions";
    const proposal = send("proposal", actions, key, {
      actionType: "close_ticket", ticketId: ticket.id, baseVersion: updated.version, payload: { reason: "Verified" },
    }, 200, "POST", ticket.id);
    const action = actions + "/" + proposal.id;
    send("approval", action + "/approve", token, { payloadHash: proposal.payloadHash });
    let status;
    for (let i = 0; i < 8; i++) {
      sleep(1);
      status = send("observe", action, token).status;
      if (status !== "approved" && status !== "executing") break;
    }
    check(status, { executed: value => value === "succeeded" });
  }
}

export function teardown({ token, revoke }) {
  send("revoke", revoke, token, undefined, 204, "DELETE");
}
