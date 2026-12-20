import { runTriage, triageGrants } from "../apps/worker/src/triage.ts";
import { ResourceIdSchema } from "@jekro/shared";
import { text } from "node:stream/consumers";

// Human setup is separate from agent execution. The runner receives only
// assignment coordinates and the new scoped credential.
export async function prepareTriage(api, username, password, existingProject) {
  if (!/^http:\/\/127\.0\.0\.1:\d+(?:\/api)?$/.test(api)) throw new Error("Use the loopback development API");
  let token;
  async function send(path, data) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(api + path, {
      headers, method: data ? "POST" : "DELETE", body: JSON.stringify(data),
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Setup request failed (HTTP ${response.status})`);
    if (response.status !== 204) return response.json();
  }
  token = (await send("/auth/login", { username, password })).token;
  const name = "Safari triage " + crypto.randomUUID().slice(0, 8);
  const projectId = ResourceIdSchema.parse(existingProject ?? (await send("/projects", { name })).id);
  const project = "/projects/" + projectId;
  const agent = await send(project + "/agents", { name: "Triage Agent", allowedActions: triageGrants });
  const ticket = await send(project + "/tickets", {
    title: "Login button unresponsive on Safari", assignee: { kind: "agent", id: agent.id },
  });
  const keys = project + "/agents/" + agent.id + "/keys";
  const issued = await send(keys, {});
  try {
    const actions = await runTriage({ projectId, ticketId: ticket.id, baseVersion: ticket.version },
      { api, key: issued.key });
    return { projectId, ticketId: ticket.id, ...actions, ...(!existingProject && { name }) };
  } finally {
    await send(keys + "/" + issued.id);
  }
}

if (import.meta.main) {
  const username = process.argv[2];
  if (!username || process.stdin.isTTY) throw new Error("Supply a local username and pipe the password on stdin");
  try {
    const api = "http://127.0.0.1:" + (process.env.PORT ?? "3000");
    const demo = await prepareTriage(api, username, (await text(process.stdin)).replace(/\r?\n$/, ""));
    console.log(`Sign in, select ${demo.name} and open Approvals. Ticket ID ${demo.ticketId}`);
  } catch {
    console.error("Triage setup failed. Check login, API and worker. Inspect the project's agent credentials before retrying.");
    process.exitCode = 1;
  }
}
