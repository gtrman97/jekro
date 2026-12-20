import { MemberListSchema, AccountSessionSchema, ProjectSchema, ProjectsSchema } from "@jekro/shared";
import type { AccountSession, InternalAction } from "@jekro/shared";
import {
  PendingReviewsSchema, CodingExecutionSchema, CodingHistorySchema, TicketDetailSchema, DemoSessionSchema, ProjectOverviewSchema, RecentTicketHistorySchema, TicketAgentWorkflowSchema, TicketSummarySchema,
} from "@jekro/shared";
import type { CreateTicket, DemoSession, EditTicket, TicketDetail, UpdateTicketStatus } from "@jekro/shared";

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

async function json(path: string, options?: RequestInit): Promise<unknown> {
  const response = await fetch(`/api${path}`, options);
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const reason = body && typeof body === "object" && "error" in body && typeof body.error === "string"
      ? body.error
      : "The workspace could not be reached. Try again.";
    const code = body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code : undefined;
    throw new ApiError(response.status, response.status >= 500 && response.status !== 503
      ? "The workspace could not be reached. Try again."
      : reason, code);
  }
  return response.status === 204 ? undefined : response.json();
}

export const accountsAvailable = () => available("/auth");
export const demoAvailable = () => available("/demo");

async function available(path: string) {
  try {
    await json(path);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false;
    throw error;
  }
}

export async function signIn(register: boolean, username: string, password: string) {
  return AccountSessionSchema.parse(await json(register ? "/auth/register" : "/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }),
  }));
}

export async function createProject(account: AccountSession, name: string) {
  return ProjectSchema.parse(await json("/projects", {
    method: "POST", headers: { Authorization: "Bearer " + account.token, "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  }));
}

export async function readProjects(account: AccountSession, signal: AbortSignal, after?: string) {
  return ProjectsSchema.parse(await json("/projects" + (after ? "?after=" + encodeURIComponent(after) : ""), {
    signal, headers: { Authorization: "Bearer " + account.token },
  }));
}

export async function openDemo(session?: DemoSession) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (session) headers.set("Authorization", `Bearer ${session.token}`);
  return DemoSessionSchema.parse(await json(session ? "/demo/reset" : "/demo/session", {
    method: "POST", headers,
  }));
}

export async function readProject(session: DemoSession, signal: AbortSignal) {
  return ProjectOverviewSchema.parse(await json(`/projects/${session.projectId}`, {
    signal, headers: { Authorization: `Bearer ${session.token}` },
  }));
}

export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "The workspace could not be reached. Try again.";
}

export async function patchTicketStatus(session: DemoSession, ticketId: string, update: UpdateTicketStatus) {
  return TicketSummarySchema.parse(await json(
    `/projects/${session.projectId}/tickets/${encodeURIComponent(ticketId)}/status`,
    {
      method: "PATCH",
      headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(update),
    },
  ));
}

export async function readAgentWorkflow(session: DemoSession, ticketId: string, signal: AbortSignal) {
  const ticketPath = `/projects/${session.projectId}/tickets/${encodeURIComponent(ticketId)}`;
  const options = { signal, headers: { Authorization: `Bearer ${session.token}` } };
  const workflow = TicketAgentWorkflowSchema.parse(await json(`${ticketPath}/agent-workflow`, options));
  // Read history after the workflow snapshot so confirmed transitions already appear in the timeline.
  const history = RecentTicketHistorySchema.parse(await json(`${ticketPath}/history?recent=true`, options));
  return { ...workflow, history };
}

function postWorkflow(session: DemoSession, path: string, body: object) {
  return json(`/projects/${session.projectId}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function runDemoAgent(session: DemoSession, ticketId: string, expectedVersion: number, actionType: InternalAction) {
  return postWorkflow(session, `tickets/${encodeURIComponent(ticketId)}/run-demo-agent`, { expectedVersion, actionType });
}

export async function readPending(session: DemoSession, signal: AbortSignal, after: string | null) {
  const cursor = after ? "&after=" + encodeURIComponent(after) : "";
  return PendingReviewsSchema.parse(await json(`/projects/${session.projectId}/actions?state=proposed${cursor}`, {
    signal, headers: { Authorization: `Bearer ${session.token}` },
  }));
}

export function decideProposal(session: DemoSession, actionId: string, payloadHash: string, decision: "approve" | "reject") {
  return postWorkflow(session, `actions/${encodeURIComponent(actionId)}/${decision}`, { payloadHash });
}

export async function saveTicket(session: DemoSession, fields: CreateTicket | EditTicket, id?: string) {
  return TicketDetailSchema.parse(await json(
    `/projects/${session.projectId}/tickets${id ? `/${encodeURIComponent(id)}` : ""}`,
    {
      method: id ? "PUT" : "POST",
      headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    },
  ));
}

export async function readCoding(session: DemoSession, ticketId: string, signal: AbortSignal) {
  return CodingHistorySchema.parse(await json(
    `/projects/${session.projectId}/tickets/${encodeURIComponent(ticketId)}/coding-executions`,
    { signal, headers: { Authorization: `Bearer ${session.token}` } },
  ));
}

export async function dispatchCoding(session: DemoSession, ticketId: string, expectedVersion: number, requestId: string) {
  return CodingExecutionSchema.parse(await postWorkflow(session,
    `tickets/${encodeURIComponent(ticketId)}/coding-executions`, { expectedVersion, requestId }));
}

export async function readMembers(session: DemoSession, signal: AbortSignal) {
  return MemberListSchema.parse(await json(`/projects/${session.projectId}/members`, {
    signal, headers: { Authorization: `Bearer ${session.token}` },
  }));
}

export async function deleteTicket(session: DemoSession, ticket: Pick<TicketDetail, "id" | "version">) {
  await json(`/projects/${session.projectId}/tickets/${encodeURIComponent(ticket.id)}`, {
    method: "DELETE", headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expectedVersion: ticket.version }),
  });
}
