import {
  DemoSessionSchema, ProjectOverviewSchema, TicketSummarySchema,
} from "@jekro/shared";
import type { DemoSession, UpdateTicketStatus } from "@jekro/shared";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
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
    throw new ApiError(response.status, response.status >= 500 && response.status !== 503
      ? "The workspace could not be reached. Try again."
      : reason);
  }
  return response.json();
}

export async function demoAvailable() {
  try {
    await json("/demo");
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return false;
    throw error;
  }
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

export async function readTicket(session: DemoSession, ticketId: string, signal: AbortSignal) {
  return TicketSummarySchema.parse(await json(
    `/projects/${session.projectId}/tickets/${encodeURIComponent(ticketId)}`,
    { signal, headers: { Authorization: `Bearer ${session.token}` } },
  ));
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
