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

export const SetStatusAction = {
  staleness: "strict",
  effectClass: "reversible",
} as const;

export const TicketPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);
const ticketText = (limit: number) => z.string().trim().max(limit, `Use at most ${limit} characters.`)
  .regex(/^[^\uD800-\uDFFF]*$/u).refine((value) => !value.includes("\u0000"));
export const TicketFieldsSchema = z.strictObject({
  title: ticketText(200).min(1, "Enter a title."),
  description: ticketText(8000),
  acceptanceCriteria: ticketText(4000),
  priority: TicketPrioritySchema,
  status: TicketStatusSchema,
});
export const ResourceIdSchema = z.uuid().transform((id) => id.toLowerCase());
export const AssigneeSchema = z.strictObject({ kind: z.enum(["user", "agent"]), id: ResourceIdSchema });
export const CreateTicketSchema = TicketFieldsSchema.partial({
  description: true, acceptanceCriteria: true, priority: true, status: true,
}).extend({ assignee: AssigneeSchema.optional() });
export type CreateTicket = z.infer<typeof CreateTicketSchema>;
export const DeleteTicketSchema = UpdateTicketStatusSchema.pick({ expectedVersion: true });
export const EditTicketSchema = TicketFieldsSchema.extend({
  assignee: AssigneeSchema.nullable().optional(),
  expectedVersion: UpdateTicketStatusSchema.shape.expectedVersion,
});
export type EditTicket = z.infer<typeof EditTicketSchema>;

export const SetTicketPriorityPayloadSchema = z.strictObject({ priority: TicketPrioritySchema });
export const AddTicketCommentPayloadSchema = z.strictObject({
  body: z.string().min(1).max(2000).regex(/^[^\uD800-\uDFFF]*$/u)
    .refine((body) => body.trim().length > 0 && !body.includes("\u0000")),
});

export const InternalActionSchema = z.enum([
  "set_status", "set_priority", "add_comment", "assign_ticket", "close_ticket", "create_subticket",
]);
export type InternalAction = z.infer<typeof InternalActionSchema>;

export const internalActions = {
  assign_ticket: { staleness: "strict", effectClass: "reversible" },
  close_ticket: { staleness: "strict", effectClass: "reversible" },
  create_subticket: { staleness: "none", effectClass: "compensatable" },
  set_status: SetStatusAction,
  set_priority: { staleness: "strict", effectClass: "reversible" },
  add_comment: { staleness: "none", effectClass: "compensatable" },
} as const;

export const internalPayloads = {
  assign_ticket: z.strictObject({ assignee: AssigneeSchema }),
  close_ticket: z.strictObject({ reason: ticketText(500).min(1) }),
  create_subticket: z.strictObject({ title: ticketText(200).min(1) }),
  set_status: SetTicketStatusPayloadSchema.strict(),
  set_priority: SetTicketPriorityPayloadSchema,
  add_comment: AddTicketCommentPayloadSchema,
};

const proposalTarget = {
  ticketId: z.uuid(),
  baseVersion: UpdateTicketStatusSchema.shape.expectedVersion,
};

export const ProposeStatusSchema = z.strictObject({
  ...proposalTarget, actionType: z.literal("set_status"), payload: internalPayloads.set_status,
});

export const ProposeInternalActionSchema = z.discriminatedUnion("actionType", [
  ProposeStatusSchema,
  z.strictObject({ ...proposalTarget, actionType: z.literal("assign_ticket"), payload: internalPayloads.assign_ticket }),
  z.strictObject({ ...proposalTarget, actionType: z.literal("close_ticket"), payload: internalPayloads.close_ticket }),
  z.strictObject({ ...proposalTarget, actionType: z.literal("create_subticket"), payload: internalPayloads.create_subticket }),
  z.strictObject({ ...proposalTarget, actionType: z.literal("set_priority"), payload: internalPayloads.set_priority }),
  z.strictObject({ ...proposalTarget, actionType: z.literal("add_comment"), payload: internalPayloads.add_comment }),
]);
export type InternalProposal = z.infer<typeof ProposeInternalActionSchema>;

export const ApproveActionSchema = z.strictObject({
  payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export const HistoryCursorSchema = z.string().refine((cursor) =>
  /^(0|[1-9][0-9]{0,18})$/.test(cursor) && BigInt(cursor) <= 9_223_372_036_854_775_807n,
);

export const DemoSessionSchema = z.object({
  username: z.string().optional(),
  token: z.string().min(1),
  projectId: ResourceIdSchema,
  expiresAt: z.iso.datetime(),
});
export type DemoSession = z.infer<typeof DemoSessionSchema>;

export const TicketSummarySchema = z.object({
  id: ResourceIdSchema,
  title: z.string(),
  status: TicketStatusSchema,
  priority: TicketPrioritySchema,
  version: z.number().int().positive(),
});
export type TicketSummary = z.infer<typeof TicketSummarySchema>;

export const TicketDetailSchema = TicketSummarySchema.extend({
  assignee: AssigneeSchema.optional(),
  parentId: ResourceIdSchema.optional(),
  description: z.string(),
  acceptanceCriteria: z.string(),
});
export type TicketDetail = z.infer<typeof TicketDetailSchema>;

export const ProjectOverviewSchema = z.object({
  id: ResourceIdSchema,
  name: z.string(),
  tickets: z.array(TicketSummarySchema),
  ticketCounts: z.partialRecord(TicketStatusSchema, z.number().int().nonnegative()),
  pendingTicketIds: z.array(ResourceIdSchema).default([]),
  lastInFlightApprovalAt: z.iso.datetime().nullable().default(null),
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

export const RunDemoAgentSchema = z.strictObject({
  expectedVersion: UpdateTicketStatusSchema.shape.expectedVersion,
  actionType: InternalActionSchema.extract(["set_status", "set_priority", "add_comment"]).default("set_status"),
});

const actionStatus = z.enum([
  "proposed", "approved", "executing", "succeeded", "failed", "rejected", "expired",
  "outcome_unknown", "needs_review", "compensating", "compensated",
]);

const proposalSummary = z.object({
  id: ResourceIdSchema,
  proposerName: z.string(),
  status: actionStatus,
  payloadHash: ApproveActionSchema.shape.payloadHash,
  baseVersion: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  expired: z.boolean(),
  approvedAt: z.iso.datetime().nullable(),
  jobStatus: z.string().nullable(),
});

export const TicketAgentWorkflowSchema = z.object({
  ticket: TicketDetailSchema,
  agent: z.object({ id: ResourceIdSchema, name: z.string(), allowedActions: z.array(z.string()) }).nullable(),
  proposals: z.array(z.discriminatedUnion("actionType", [
    proposalSummary.extend({
      actionType: z.literal("assign_ticket"),
      payload: internalPayloads.assign_ticket,
      preview: z.object({ assignee: z.object({ from: AssigneeSchema.nullable(), to: AssigneeSchema }) }),
    }),
    proposalSummary.extend({
      actionType: z.literal("close_ticket"),
      payload: internalPayloads.close_ticket,
      preview: z.object({ status: z.object({ from: TicketStatusSchema, to: z.literal("done") }), reason: z.string() }),
    }),
    proposalSummary.extend({
      actionType: z.literal("create_subticket"),
      payload: internalPayloads.create_subticket,
      preview: internalPayloads.create_subticket,
    }),
    proposalSummary.extend({
      actionType: z.literal("set_status"),
      payload: internalPayloads.set_status,
      preview: z.object({ status: z.object({ from: TicketStatusSchema }) }),
    }),
    proposalSummary.extend({
      actionType: z.literal("set_priority"),
      payload: internalPayloads.set_priority,
      preview: z.object({ priority: z.object({ from: TicketPrioritySchema, to: TicketPrioritySchema }) }),
    }),
    proposalSummary.extend({
      actionType: z.literal("add_comment"),
      payload: internalPayloads.add_comment,
      preview: internalPayloads.add_comment,
    }),
  ])),
});
export type TicketAgentWorkflow = z.infer<typeof TicketAgentWorkflowSchema>;

export const PendingReviewsSchema = z.object({
  proposals: z.array(TicketAgentWorkflowSchema.shape.proposals.element.and(z.object({
    ticketId: ResourceIdSchema, ticketTitle: z.string(),
  }))),
  nextCursor: ResourceIdSchema.nullable(),
});

export const TicketDeletionSchema = z.object({
  actorId: ResourceIdSchema, createdAt: z.iso.datetime(), version: z.number().int().positive(),
  assignee: AssigneeSchema.nullable(),
});
export const RecentTicketHistorySchema = z.object({
  deletion: TicketDeletionSchema.optional(),
  events: z.array(z.object({
    id: HistoryCursorSchema,
    eventType: z.string(),
    actorType: z.string().nullable(),
    actorId: z.string().nullable(),
    actorName: z.string().nullable(),
    actionType: z.string(),
    createdAt: z.iso.datetime(),
    result: z.object({ status: TicketStatusSchema.optional(), priority: TicketPrioritySchema.optional(),
      body: z.string().optional(), reason: z.string().optional(), assignee: AssigneeSchema.optional(),
      childId: ResourceIdSchema.optional(), title: z.string().optional() }).nullable().optional(),
    details: z.object({ cause: z.string().optional(), policy_rule_version: z.string().optional() }).nullable(),
  })),
  hasMore: z.boolean(),
});

export const DispatchCodingSchema = z.strictObject({
  expectedVersion: UpdateTicketStatusSchema.shape.expectedVersion,
  requestId: ResourceIdSchema,
});
export const CodingTaskSchema = TicketFieldsSchema.pick({
  title: true, description: true, acceptanceCriteria: true,
}).extend({ projectId: ResourceIdSchema, ...proposalTarget });
export type CodingTask = z.infer<typeof CodingTaskSchema>;

export const CodingResultSchema = z.strictObject({
  simulated: z.literal(true),
  summary: ticketText(512).min(1),
  diff: ticketText(4096).min(1),
  validation: z.literal("Simulated pass · No repository tests were run."),
});
const executionTime = z.date().transform((date) => date.toISOString()).or(z.iso.datetime());
export const CodingExecutionSchema = z.strictObject({
  id: ResourceIdSchema,
  requestedBy: ResourceIdSchema,
  provider: z.literal("simulated"),
  task: CodingTaskSchema,
  state: z.enum(["queued", "running", "succeeded", "failed"]),
  createdAt: executionTime,
  startedAt: executionTime.nullable(),
  finishedAt: executionTime.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  failure: z.enum(["simulation_failed", "interrupted", "session_ended"]).nullable(),
  result: CodingResultSchema.nullable(),
});
export const CodingHistorySchema = z.array(CodingExecutionSchema).max(10);

const grants = z.array(InternalActionSchema).max(InternalActionSchema.options.length)
  .refine((types) => new Set(types).size === types.length);
export const CreateAgentSchema = z.strictObject({ name: ticketText(100).min(1), allowedActions: grants });
export const UpdateAgentSchema = CreateAgentSchema.partial().refine((input) => Object.keys(input).length > 0);
export const IssueKeySchema = z.strictObject({});

export const AccountInputSchema = z.strictObject({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{3,40}$/),
  password: z.string().min(12).max(256).regex(/^[^\uD800-\uDFFF]*$/u),
});
export const AccountSessionSchema = z.object({
  token: z.string().min(1), expiresAt: z.iso.datetime(),
  user: z.object({ id: ResourceIdSchema, username: z.string() }),
});
export type AccountSession = z.infer<typeof AccountSessionSchema>;
export const CreateProjectSchema = z.strictObject({ name: ticketText(100).min(1) });
export const ProjectSchema = z.object({ id: ResourceIdSchema, name: z.string() });
export const ProjectsSchema = z.array(ProjectSchema);
export const RoleChangeSchema = z.strictObject({ role: z.enum(["admin", "manager", "developer", "submitter"]) });
export const MemberListSchema = z.array(z.object({ userId: ResourceIdSchema, username: z.string().nullable() }));
export const MemberSchema = RoleChangeSchema.extend({ userId: ResourceIdSchema });

export const AgentIdentitySchema = z.object({ id: ResourceIdSchema, allowedActions: z.array(z.string()) });
export const ActionReceiptSchema = z.object({ id: ResourceIdSchema, status: actionStatus });
