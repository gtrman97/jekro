import { runTriage } from "./triage.ts";

const [projectId, ticketId, version] = process.argv.slice(2);
const key = process.env.JEKRO_AGENT_KEY;
if (!projectId || !ticketId || !version || !key) {
  throw new Error("Set JEKRO_AGENT_KEY and provide project ID, ticket ID and original version");
}
try {
  const actions = await runTriage({ projectId, ticketId, baseVersion: Number(version) },
    { api: process.env.JEKRO_API_URL ?? "http://127.0.0.1:3000", key });
  console.log(JSON.stringify({ event: "triage_submitted", ...actions }));
} catch {
  console.error(JSON.stringify({ event: "triage_interrupted", hint: "Check assignment, grants, version, API and worker" }));
  process.exitCode = 1;
}
