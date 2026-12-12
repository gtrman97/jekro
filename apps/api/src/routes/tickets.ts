import { Router } from "express";
import type { RequestHandler } from "express";
import { CreateTicketSchema } from "@jekro/shared";
import { ApiError } from "../middleware/errors.ts";
import { jsonBody } from "../middleware/json.ts";

export const ticketRoutes = Router();

const createTicket: RequestHandler<Record<string, never>, unknown, unknown> = (
  request,
) => {
  const ticket = CreateTicketSchema.safeParse(request.body);
  if (!ticket.success) {
    throw new ApiError(400, "Invalid ticket data");
  }

  // Legacy unscoped requests cannot identify an authorized project.
  throw new ApiError(501, "Ticket creation not implemented");
};

ticketRoutes.post("/tickets", ...jsonBody, createTicket);
