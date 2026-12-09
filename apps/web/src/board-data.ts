import { TicketStatusSchema } from "@jekro/shared";
import type { TicketStatus, TicketSummary } from "@jekro/shared";

export const boardStatuses = TicketStatusSchema.options;

export function groupTickets(tickets: TicketSummary[]) {
  const columns: Record<TicketStatus, TicketSummary[]> = {
    open: [], in_progress: [], in_review: [], done: [],
  };
  for (const ticket of tickets) columns[ticket.status].push(ticket);
  return columns;
}

export function statusMove(ticket: TicketSummary | undefined, destination: unknown) {
  const target = TicketStatusSchema.safeParse(destination);
  if (!ticket || !target.success || ticket.status === target.data) return;
  return { ticketId: ticket.id, status: target.data, expectedVersion: ticket.version };
}
