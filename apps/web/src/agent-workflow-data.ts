import { internalActions } from "@jekro/shared";
import type { TicketAgentWorkflow } from "@jekro/shared";

type Proposal = TicketAgentWorkflow["proposals"][number];

export function inFlight(proposal: Proposal) {
  return proposal.status === "approved" || proposal.status === "executing";
}

export function workflowPollingInterval(approvedAt: string | null | undefined) {
  if (!approvedAt) return false;
  const age = Date.now() - Date.parse(approvedAt);
  return age >= -5_000 && age < 120_000 ? 2_000 : false;
}

export function proposalState(proposal: Proposal, ticketVersion: number, staleResponse: boolean) {
  switch (proposal.status) {
    case "proposed":
      if (proposal.expired) return "Expired";
      if ((internalActions[proposal.actionType]?.staleness !== "none" && proposal.baseVersion !== ticketVersion) || staleResponse) return "Stale";
      return "Awaiting approval";
    case "approved":
      if (proposal.jobStatus === "pending") return "Queued";
      if (proposal.jobStatus === "running") return "Executing";
      return "Approved";
    case "executing": return "Executing";
    case "succeeded": return "Executed";
    case "failed": return "Failed";
    case "expired": return "Expired";
    case "rejected": return "Rejected";
    case "outcome_unknown": return "Outcome unknown";
    case "needs_review": return "Needs review";
    case "compensating": return "Compensating";
    case "compensated": return "Compensated";
  }
}
