import { writeFile } from "node:fs/promises";
import { z } from "zod";
import * as shared from "../dist/index.js";

const id = shared.ResourceIdSchema;
const time = z.iso.datetime();
const version = shared.TicketSummarySchema.shape.version;
const receipt = shared.ActionReceiptSchema.extend({ createdAt: time });
const proposal = receipt.extend({
  baseVersion: version, expiresAt: time, payloadHash: shared.ApproveActionSchema.shape.payloadHash,
});
const member = shared.MemberSchema;
const agent = shared.CreateAgentSchema.extend({ id, active: z.boolean() });
const event = shared.RecentTicketHistorySchema.shape.events.element.extend({
  actionId: id, fromState: z.string().nullable(), toState: z.string(), details: z.record(z.string(), z.unknown()),
});
const history = shared.RecentTicketHistorySchema.extend({ events: z.array(event) });
const execution = shared.CodingExecutionSchema.extend({
  createdAt: time, startedAt: time.nullable(), finishedAt: time.nullable(),
});

// Only add wire shapes that do not already have a shared validator.
const models = {
  Health: z.object({ status: z.literal("ok") }),
  Unavailable: z.object({ status: z.literal("unavailable") }),
  Ready: z.object({ status: z.literal("ready") }),
  Enabled: z.object({ enabled: z.literal(true) }),
  User: shared.AccountSessionSchema.shape.user,
  ProjectList: z.array(shared.ProjectSchema.extend(shared.RoleChangeSchema.shape)),
  Members: z.array(member.extend({ username: z.string().nullable() })),
  Agent: agent, Agents: z.array(agent),
  Keys: z.array(z.object({ id, prefix: z.string().nullable(), revokedAt: time.nullable() })),
  IssuedKey: z.object({ id, prefix: z.string(), key: z.string() }),
  Proposal: proposal, Decision: receipt,
  Action: proposal.extend({
    ticketId: id, proposerId: id, actionType: shared.InternalActionSchema, payload: z.unknown(),
    preview: z.unknown(), result: z.unknown(), resultVersion: version.nullable(),
  }),
  History: z.union([history, history.omit({ hasMore: true }).extend({ nextCursor: shared.HistoryCursorSchema.nullable() })]),
  Execution: execution, Executions: z.array(execution).max(10),
  Error: z.object({ error: z.string(), code: z.string().optional() }),
};

const schemas = {};
const validators = new Map();
function content(name) {
  const model = models[name] ?? shared[name + "Schema"];
  validators.set(name, model);
  const { $schema, ...schema } = model.toJSONSchema({ io: "input" });
  schemas[name] = schema;
  return { "application/json": { schema: { $ref: "#/components/schemas/" + name } } };
}

const paths = {};
const errors = {
  400: "Invalid JSON, cursor or fields", 401: "Invalid or missing credential", 403: "Insufficient project role or grant",
  404: "Missing, hidden or disabled resource", 409: "Version, state, approval hash or idempotency conflict",
  413: "Request too large", 415: "Unsupported JSON content type or encoding", 429: "Rate limited. See Retry-After",
  500: "Unexpected service error", 501: "Legacy route unavailable", 503: "Demo capacity reached",
};
const responses = Object.fromEntries(Object.entries(errors).map(([code, description]) =>
  ["Error" + code, { description, content: content("Error") }]));
const human = [{ human: [] }];
const machine = [{ agent: [] }];
const either = [...human, ...machine];
const uuid = { type: "string", format: "uuid" };
const after = { in: "query", name: "after", schema: uuid };
const page = { parameters: [after] };

function route(method, path, summary, output, {
  security = human, input, status = 200, parameters = [], conflicts = false, extra = [],
} = {}) {
  const codes = new Set([404, 500, ...extra]);
  if (security.length) [401, 403, 429].forEach(code => codes.add(code));
  if (input) [400, 413, 415].forEach(code => codes.add(code));
  if (parameters.length) codes.add(400);
  if (conflicts) codes.add(409);
  const result = Object.fromEntries([...codes].map(code => [code, { $ref: "#/components/responses/Error" + code }]));
  if (output || status === 204) result[status] = {
    description: status === 204 ? "No content" : "Success", ...(output && { content: content(output) }),
  };
  const operation = {
    summary, security, responses: result,
    parameters: [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) =>
      ({ in: "path", name, required: true, schema: uuid })).concat(parameters),
  };
  if (input) operation.requestBody = { required: true, content: content(input) };
  (paths[path] ??= {})[method] = operation;
  return operation;
}

for (const path of ["/health", "/healthz"]) route("get", path, "Process liveness", "Health", { security: [] });
route("get", "/readyz", "Database readiness", "Ready", { security: [] }).responses[503] = {
  description: "Database unavailable", content: content("Unavailable"),
};
for (const path of ["/auth", "/demo"]) route("get", path, "Check optional feature availability", "Enabled", { security: [] });
route("post", "/auth/register", "Register a local account", "AccountSession",
  { security: [], input: "AccountInput", status: 201, conflicts: true, extra: [429] });
route("post", "/auth/login", "Sign in", "AccountSession", { security: [], input: "AccountInput", extra: [401, 429] });
route("get", "/auth/me", "Read current account", "User");
for (const mode of ["session", "reset"]) {
  route("post", "/demo/" + mode, "Provision demo " + mode + " with JSON content type", "DemoSession",
    { security: mode === "session" ? [] : human, status: 201, extra: [415, 429, 503] }).requestBody =
    { required: false, content: { "application/json": { schema: { type: "object" } } } };
}
route("post", "/tickets", "Legacy unscoped route, never creates tickets", null,
  { security: [], input: "CreateTicket", extra: [501] });
route("get", "/projects", "List up to 100 account projects", "ProjectList", page);
route("post", "/projects", "Create project as Admin", "Project", { input: "CreateProject", status: 201 });
const project = "/projects/{projectId}";
const members = project + "/members";
const agents = project + "/agents";
const agentPath = agents + "/{agentId}";
const tickets = project + "/tickets";
const ticket = tickets + "/{ticketId}";
const actions = project + "/actions";
const action = actions + "/{actionId}";
route("get", project, "Overview including newest 100 active tickets", "ProjectOverview");
route("get", members, "List up to 100 members", "Members", page);
route("post", members, "Admin or Manager adds member. Admin alone grants Admin", "Member",
  { input: "Member", status: 201, conflicts: true });
route("patch", members + "/{userId}", "Admin or Manager changes role. Admin alone manages Admins", "Member", { input: "RoleChange" });
route("delete", members + "/{userId}", "Admin or Manager removes unassigned member", null, { status: 204, conflicts: true });
route("get", project + "/agent", "Read own identity and grants", "AgentIdentity", { security: machine });
route("get", agents, "Admin lists up to 100 agents", "Agents", page);
route("post", agents, "Admin creates agent", "Agent", { input: "CreateAgent", status: 201 });
route("patch", agentPath, "Admin changes name or grants", "Agent", { input: "UpdateAgent" });
route("delete", agentPath, "Admin deactivates agent and revokes keys", null, { status: 204 });
route("get", agentPath + "/keys", "Admin lists up to 100 key records", "Keys", page);
route("post", agentPath + "/keys", "Admin issues key shown once", "IssuedKey", { input: "IssueKey", status: 201 });
route("delete", agentPath + "/keys/{keyId}", "Admin revokes key", null, { status: 204 });
route("post", tickets, "Create ticket. Assignment requires update permission and a non-demo account", "TicketDetail",
  { input: "CreateTicket", status: 201 });
route("get", ticket, "Read active ticket", "TicketDetail", { security: either });
route("put", ticket, "Admin, Manager or Developer edits ticket. Null clears assignment, omission preserves it", "TicketDetail",
  { input: "EditTicket", conflicts: true });
route("patch", ticket + "/status", "Admin, Manager or Developer moves ticket", "TicketSummary",
  { input: "UpdateTicketStatus", conflicts: true });
route("delete", ticket, "Admin or Manager soft-deletes a ticket without active children", null,
  { input: "DeleteTicket", conflicts: true, status: 204 });
route("get", ticket + "/agent-workflow", "Read ticket and latest ten proposals", "TicketAgentWorkflow");
route("post", ticket + "/run-demo-agent", "Demo reviewer requests a scripted proposal", "Proposal",
  { input: "RunDemoAgent", conflicts: true });
route("get", ticket + "/history", "Read 100 events. Use recent=true without after for newest first", "History", {
  security: either, parameters: [{ ...after, schema: { type: "string", pattern: "^[0-9]{1,19}$" } },
    { in: "query", name: "recent", schema: { type: "boolean" } }],
});
const coding = ticket + "/coding-executions";
route("get", coding, "Latest ten simulated execution snapshots", "Executions");
route("get", coding + "/{executionId}", "Read simulated execution snapshot", "Execution");
const dispatch = route("post", coding, "Ticket editor dispatches simulated task", "Execution",
  { input: "DispatchCoding", conflicts: true });
dispatch.responses[201] = { description: "New task", content: content("Execution") };
route("get", actions, "Admin or Manager lists up to 50 reviewable proposals", "PendingReviews", {
  parameters: [after, { in: "query", name: "state", required: true, schema: { type: "string", const: "proposed" } }],
});
route("post", actions, "Propose a granted action or replay the identical request", "Proposal", {
  input: "ProposeInternalAction", security: machine, conflicts: true, parameters: [{
    in: "header", name: "Idempotency-Key", required: true, schema: { type: "string", pattern: "^[!-~]{1,128}$" },
  }],
});
route("get", action, "Read scoped action, preview and result", "Action", { security: either });
for (const decision of ["approve", "reject"]) {
  route("post", action + "/" + decision, "Admin or Manager may " + decision + " the exact preview", "Decision",
    { input: "ApproveAction", conflicts: true });
}

export const document = {
  openapi: "3.1.0", info: { title: "Jekro HTTP API", version: "1.0.0",
    description: "Use the API origin directly or prefix paths with /api through the web proxy. Local accounts and demo provisioning are opt-in. Responses include X-Request-Id." },
  paths, components: { schemas, responses, securitySchemes: {
    human: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    agent: { type: "http", scheme: "bearer", bearerFormat: "Project-scoped Jekro agent key" },
  } },
};

// Exercise the exact models used for the document against HTTP responses.
export function responseModel(method, url, status) {
  const [path] = url.split("?");
  const route = Object.keys(paths).find(template =>
    new RegExp("^" + template.replace(/\{\w+\}/g, "[^/]+") + "$").test(path));
  const response = paths[route]?.[method.toLowerCase()]?.responses[status];
  if (!response) throw new Error("Undocumented HTTP response: " + method + " " + path + " " + status);
  if (status === 204) return z.undefined();
  const definition = response.$ref ? responses[response.$ref.split("/").at(-1)] : response;
  const name = definition.content["application/json"].schema.$ref.split("/").at(-1);
  return validators.get(name);
}

if (import.meta.main) await writeFile(new URL("../dist/openapi.json", import.meta.url), JSON.stringify(document, null, 2) + "\n");
