import { z } from "zod";

export const TicketStatusSchema = z.enum([
  "open",
  "in_progress",
  "in_review",
  "done",
]);

export const SetTicketStatusPayloadSchema = z.object({ status: TicketStatusSchema.exclude(["done"]) });

export type TicketStatus = z.infer<typeof TicketStatusSchema>;

export const CreateTicketSchema = z.object({
  title: z.string().trim().min(1),
});

export type CreateTicket = z.infer<typeof CreateTicketSchema>;
export const SetStatusAction = {
  staleness: "strict",
  effectClass: "reversible",
} as const;

export const ProposeStatusSchema = z.strictObject({
  actionType: z.literal("set_status"),
  ticketId: z.uuid(),
  baseVersion: z.number().int().min(1).max(2_147_483_647),
  payload: SetTicketStatusPayloadSchema.strict(),
});

export const ApproveActionSchema = z.strictObject({
  payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export const ResourceIdSchema = z.uuid().transform((id) => id.toLowerCase());
export const HistoryCursorSchema = z.string().refine((cursor) =>
  /^(0|[1-9][0-9]{0,18})$/.test(cursor) && BigInt(cursor) <= 9_223_372_036_854_775_807n,
);
