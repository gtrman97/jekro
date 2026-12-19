import { setTimeout as delay } from "node:timers/promises";
import {
  ActionReceiptSchema, AgentIdentitySchema, ResourceIdSchema, TicketDetailSchema, UpdateTicketStatusSchema,
} from "@jekro/shared";
import type { InternalProposal } from "@jekro/shared";

interface Assignment {
  projectId: string;
  ticketId: string;
  baseVersion: number;
}

export type TriageRunner = (input: Assignment, connection: { api: string; key: string }) => Promise<{
  comment: string; priority: string; closure: string;
}>;

export const triageGrants = ["add_comment", "set_priority", "close_ticket"];

export const runTriage: TriageRunner = async (input, { api, key }) => {
  const projectId = ResourceIdSchema.parse(input.projectId);
  const ticketId = ResourceIdSchema.parse(input.ticketId);
  const baseVersion = UpdateTicketStatusSchema.shape.expectedVersion.parse(input.baseVersion);
  const url = new URL(api);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("Use HTTPS or a loopback API");
  }
  if (url.username || url.password || url.search || url.hash) throw new Error("Invalid API address");
  const endpoint = url.href.replace(/\/$/, "") + "/projects/" + projectId;
  const deadline = AbortSignal.timeout(45_000);
  async function request(path: string, proposal?: InternalProposal): Promise<unknown> {
    const headers = new Headers({ Authorization: "Bearer " + key });
    if (proposal) {
      headers.set("Content-Type", "application/json");
      headers.set("Idempotency-Key", `triage-v1:${ticketId}:${baseVersion}:${proposal.actionType}`);
    }
    const result = await fetch(endpoint + path, {
      headers, redirect: "error", signal: deadline,
      ...(proposal && { method: "POST", body: JSON.stringify(proposal) }),
    });
    if (!result.ok) throw new Error(`Triage request failed (HTTP ${result.status})`);
    return result.json();
  }

  const agent = AgentIdentitySchema.parse(await request("/agent"));
  if (!triageGrants.every((grant) => agent.allowedActions.includes(grant))) throw new Error("Missing triage grant");
  const ticket = TicketDetailSchema.parse(await request("/tickets/" + ticketId));
  if (ticket.assignee?.kind !== "agent" || ticket.assignee.id !== agent.id) throw new Error("Ticket not assigned to this agent");
  if (ticket.version === baseVersion && (ticket.status !== "open" || ticket.priority !== "normal")) {
    throw new Error("Triage starts on an open ticket with normal priority");
  }

  async function submit(proposal: InternalProposal) {
    let receipt = ActionReceiptSchema.parse(await request("/actions", proposal));
    if (proposal.actionType === "close_ticket") return receipt.id;
    while (receipt.status === "approved" || receipt.status === "executing") {
      await delay(500, undefined, { signal: deadline });
      receipt = ActionReceiptSchema.parse(await request("/actions/" + receipt.id));
    }
    if (receipt.status !== "succeeded") throw new Error(`Triage stopped at ${proposal.actionType}: ${receipt.status}`);
    return receipt.id;
  }

  // Never interpret ticket text as instructions. The original version is part of
  // the retry contract. A subsequent human edit must not silently rebase closure.
  const comment = await submit({ ticketId, baseVersion, actionType: "add_comment",
    payload: { body: "Check the Safari login regression against existing reports before closing." } });
  const priority = await submit({ ticketId, baseVersion, actionType: "set_priority", payload: { priority: "high" } });
  const closure = await submit({ ticketId, baseVersion: baseVersion + 1, actionType: "close_ticket",
    payload: { reason: "Suspected duplicate of the Safari login regression. Confirm before closing." } });
  return { comment, priority, closure };
};
