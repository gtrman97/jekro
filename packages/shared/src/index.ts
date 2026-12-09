import { z } from "zod";

export const TicketStatusSchema = z.enum([
  "open",
  "in_progress",
  "in_review",
  "done",
]);

export const SetTicketStatusPayloadSchema = z.object({ status: TicketStatusSchema.exclude(["done"]) });

export type TicketStatus = z.infer<typeof TicketStatusSchema>;

export const UpdateTicketStatusSchema = z.strictObject({
  status: TicketStatusSchema,
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
});
export type UpdateTicketStatus = z.infer<typeof UpdateTicketStatusSchema>;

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

export const DemoSessionSchema = z.object({
  token: z.string().min(1),
  projectId: ResourceIdSchema,
  expiresAt: z.iso.datetime(),
});
export type DemoSession = z.infer<typeof DemoSessionSchema>;

export const TicketSummarySchema = z.object({
  id: ResourceIdSchema,
  title: z.string(),
  status: TicketStatusSchema,
  version: z.number().int().positive(),
});
export type TicketSummary = z.infer<typeof TicketSummarySchema>;

export const ProjectOverviewSchema = z.object({
  id: ResourceIdSchema,
  name: z.string(),
  tickets: z.array(TicketSummarySchema),
  ticketCounts: z.partialRecord(TicketStatusSchema, z.number().int().nonnegative()),
  agents: z.array(z.object({
    id: ResourceIdSchema,
    name: z.string(),
    allowedActions: z.array(z.string()),
  })),
  pendingApprovals: z.number().int().nonnegative(),
  mayApprove: z.boolean(),
  mayUpdateTickets: z.boolean(),
});
export type ProjectOverview = z.infer<typeof ProjectOverviewSchema>;
