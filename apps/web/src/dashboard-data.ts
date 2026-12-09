import type { ProjectOverview, TicketStatus } from "@jekro/shared";

export const statusLabels: Record<TicketStatus, string> = {
  open: "Open",
  in_progress: "In Progress",
  in_review: "In Review",
  done: "Done",
};

export function totalTickets(counts: ProjectOverview["ticketCounts"]) {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}
