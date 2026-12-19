import type { PoolClient } from "pg";

export type ActionStatus =
  | "proposed"
  | "approved"
  | "executing"
  | "succeeded"
  | "failed"
  | "rejected"
  | "expired"
  | "outcome_unknown"
  | "needs_review"
  | "compensating"
  | "compensated";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface ProposedChange {
  actionType: string;
  targetId: string;
  payload: JsonValue;
  preview: JsonValue;
}

export interface ProposalInput extends ProposedChange {
  projectId: string;
  agentId: string;
  idempotencyKey: string;
  /** Target version used to prepare the payload and preview. */
  baseVersion: number;
}

export interface LedgerAction {
  id: string;
  status: ActionStatus;
  createdAt: Date;
}

export interface LedgerProposal extends LedgerAction {
  payloadHash: string;
  baseVersion: number;
  expiresAt: Date;
}

export type ApprovalContext = {
  projectId: string;
  approvedPayloadHash: string;
} & (
  | { actorType: "person"; actorId: string }
  | { actorType: "policy"; actorId: string; policyVersion: string }
);

export type ApprovalPolicy = Pick<Extract<ApprovalContext, { actorType: "policy" }>, "actorId" | "policyVersion">;

export interface ApprovalAuthorizer {
  authorizeApproval(
    client: PoolClient,
    actionId: string,
    projectId: string,
    context: ApprovalContext,
  ): Promise<void>;
}

export type StalenessRule = "strict" | "none";

/**
 * Check the agent's current permission for an action using this transaction.
 * Lock the authorization data against concurrent scope changes until commit.
 * Return false for a denial. Throw if the check cannot be completed.
 */
export type AuthorizeExecutionScope = (
  client: PoolClient,
  scope: { projectId: string; agentId: string; actionType: string },
) => Promise<boolean>;

export interface InternalActionResult {
  result: JsonValue;
  resultVersion?: number;
}

export interface ActionDefinition {
  staleness: StalenessRule;
  effectClass: "reversible" | "compensatable" | "irreversible";
  /** Check payload shape and values without side effects or database access. */
  validatePayload(payload: JsonValue): boolean;
  /** Recheck any payload-specific permissions under lock before mutation. */
  authorizeEffect?(client: PoolClient, action: ProposedChange & { projectId: string }): Promise<boolean>;
  /** Apply the PostgreSQL effect and return its result using only the supplied transaction. */
  execute(client: PoolClient, action: ProposedChange & { id: string; projectId: string }): Promise<InternalActionResult>;
}

export type TransactionAuthorization = (client: PoolClient) => Promise<void>;
export type AuthorizeProposal = TransactionAuthorization;

export interface LedgerService {
  proposeAction(input: ProposalInput, authorize?: AuthorizeProposal, policy?: ApprovalPolicy): Promise<LedgerProposal>;
  approveAction(actionId: string, context: ApprovalContext, authorizeSession?: TransactionAuthorization): Promise<LedgerAction>;
  rejectAction(actionId: string, context: Extract<ApprovalContext, { actorType: "person" }>,
    authorizeSession?: TransactionAuthorization): Promise<LedgerAction>;
  executeAction(projectId: string, jobId: string, leaseToken: string): Promise<LedgerAction>;
}

/** Load the target version under a row lock on the active ledger transaction. */
export type LockApprovalTargetVersion = (
  client: PoolClient,
  projectId: string,
  targetId: string,
) => Promise<number | undefined>;
