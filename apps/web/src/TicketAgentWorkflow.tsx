import { Alert, Box, Button, Chip, CircularProgress, Divider, Stack, Typography } from "@mui/material";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import type { InternalAction, TicketAgentWorkflow as Workflow } from "@jekro/shared";
import { inFlight, proposalState, workflowPollingInterval } from "./agent-workflow-data.ts";
import { statusLabels } from "./dashboard-data.ts";

type Proposal = Workflow["proposals"][number];

const actionLabels = {
  set_status: { preview: "Status change proposal", title: "Change ticket status" },
  set_priority: { preview: "Priority change proposal", title: "Change ticket priority" },
  add_comment: { preview: "Comment proposal", title: "Add a triage comment" },
};

function ProposalPreview({ proposal, current }: { proposal: Proposal; current: boolean }) {
  if (proposal.actionType === "add_comment") {
    return <Typography sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{proposal.payload.body}</Typography>;
  }
  const status = proposal.actionType === "set_status";
  const field = status ? "status" : "priority";
  return <dl className="workflow-preview">
    <div><dt>{current ? `Current ${field}` : `${status ? "Status" : "Priority"} at proposal`}</dt>
      <dd>{status ? statusLabels[proposal.preview.status.from] : proposal.preview.priority.from}</dd></div>
    <div><dt>Proposed {field}</dt>
      <dd>{status ? statusLabels[proposal.payload.status] : proposal.payload.priority}</dd></div>
  </dl>;
}

function DateTime({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString(undefined, {
    dateStyle: "medium", timeStyle: "short",
  })}</time>;
}

export function TicketAgentWorkflow({ workflow, mayApprove, disabled, busy, running, approving, staleId,
  run, approve, refresh }: {
  workflow: Workflow;
  mayApprove: boolean;
  disabled: boolean;
  busy: boolean;
  running: boolean;
  approving: string | undefined;
  staleId: string | undefined;
  run: (action: InternalAction) => void;
  approve: (proposal: Proposal) => void;
  refresh: () => void;
}) {
  const { ticket, agent, proposals } = workflow;
  const { version, status, priority } = ticket;
  const primaryAction = status === "open" ? "set_status" : "set_priority";
  const hasProposal = (action: InternalAction) => proposals.some((proposal) =>
    proposal.actionType === action && proposal.baseVersion === version);
  const mayRun = mayApprove && agent?.allowedActions.includes(primaryAction) &&
    (status === "open" || (status === "in_progress" && priority === "normal")) && !hasProposal(primaryAction);
  const mayComment = mayApprove && agent?.allowedActions.includes("add_comment") && !hasProposal("add_comment") &&
    !proposals.some((proposal) => proposal.actionType === "add_comment" &&
      (inFlight(proposal) || proposal.status === "succeeded" || proposalState(proposal, version, false) === "Awaiting approval"));
  return <section className="panel workflow-panel" aria-labelledby="workflow-heading">
    <Stack spacing={2}>
      <Typography component="h2" variant="h6" id="workflow-heading">Agent workflow</Typography>
      {workflow.agent && <Stack direction={{ xs: "column", sm: "row" }} spacing={2}
        sx={{ alignItems: { sm: "center" }, justifyContent: "space-between" }}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
          <span className="tile-icon"><SmartToyOutlined fontSize="small" /></span>
          <div>
            <Typography sx={{ fontWeight: 700 }}>{workflow.agent.name}</Typography>
            <Typography variant="body2" color="text.secondary">Scripted demo agent</Typography>
          </div>
        </Stack>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
          {agent?.allowedActions.includes("add_comment") && <Button variant="outlined"
            disabled={!mayComment || disabled || busy} onClick={() => run("add_comment")}>Propose triage comment</Button>}
          <Button variant="contained" onClick={() => run(primaryAction)} disabled={!mayRun || disabled || busy}
            startIcon={running ? <CircularProgress size={16} color="inherit" /> : undefined}>
            {running ? "Running agent…" : primaryAction === "set_status" || status !== "in_progress"
              ? "Run Agent" : "Propose higher priority"}
          </Button>
        </Stack>
      </Stack>}
      {workflow.proposals.length === 0 &&
        <Typography color="text.secondary">{workflow.agent && mayRun
          ? "Run the agent to prepare a change for review." : "No agent actions have been proposed for this ticket."}</Typography>}
      {workflow.proposals.map((proposal) => {
        const state = proposalState(proposal, workflow.ticket.version, staleId === proposal.id);
        const labels = actionLabels[proposal.actionType];
        return <Box key={proposal.id} component="article" className="workflow-proposal" aria-label={labels.preview}>
          <Stack spacing={1.5}>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
              <Typography component="h3" sx={{ fontWeight: 700 }}>{labels.title}</Typography>
              <Chip size="small" label={state} color={state === "Executed" ? "success" : "default"}
                className={state === "Awaiting approval" ? "proposal-awaiting" : undefined} />
            </Stack>
            <ProposalPreview proposal={proposal} current={proposal.baseVersion === ticket.version} />
            <Typography variant="body2" color="text.secondary">
              Proposed by {proposal.proposerName} · <DateTime value={proposal.createdAt} />
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {proposal.actionType === "add_comment" ? "Append-only comment" : `Expected ticket version ${proposal.baseVersion}`}
              {proposal.status === "proposed" && <> · {proposal.expired ? "Expired" : "Expires"} <DateTime value={proposal.expiresAt} /></>}
            </Typography>
            {state === "Stale" && <Alert severity="warning">
              This proposal is stale because the ticket changed after it was proposed. The newer ticket version is preserved.
            </Alert>}
            {inFlight(proposal) && <Alert severity="info" role="status">
              {state === "Executing" ? "The worker is processing the approved change." : "Approved. Waiting for the background worker."}
              {!workflowPollingInterval(proposal.approvedAt) && <> Automatic checks have paused.
                <Button onClick={refresh} color="inherit">Check status</Button></>}
            </Alert>}
            {state === "Awaiting approval" && <Typography variant="body2">
              The worker can apply this change after a reviewer approves it.
            </Typography>}
            {mayApprove && (state === "Awaiting approval" || state === "Stale") &&
              <Box><Button variant="contained" disabled={state === "Stale" || disabled || busy} onClick={() => approve(proposal)}>{approving === proposal.id ? "Approving…" : "Approve proposal"}</Button></Box>}
          </Stack>
        </Box>;
      })}
    </Stack>
  </section>;
}

const historyLabels: Record<string, string> = {
  action_approved: "Reviewer approved the change and queued execution",
  action_executing: "Worker started execution",
  action_failed: "Execution failed",
  action_expired: "Proposal expired",
  action_rejected: "Proposal rejected",
  job_attempt_failed: "Worker scheduled an execution retry",
  job_dead_lettered: "Execution needs review after repeated failures",
};

function historyLabel(event: { eventType: string; actionType: string }) {
  if (event.eventType === "action_proposed") {
    if (event.actionType === "set_priority") return "Agent proposed a priority change";
    if (event.actionType === "add_comment") return "Agent proposed a triage comment";
    return "Agent proposed a status change";
  }
  if (event.eventType === "action_succeeded") {
    if (event.actionType === "set_priority") return "Worker changed the ticket priority";
    if (event.actionType === "add_comment") return "Worker posted the triage comment";
    return "Worker changed the ticket status";
  }
  return historyLabels[event.eventType] ?? event.eventType.replaceAll("_", " ");
}

export function TicketActionHistory({ history }: {
  history: Awaited<ReturnType<typeof import("./api.ts").readAgentWorkflow>>["history"];
}) {
  return <section className="panel workflow-panel" aria-labelledby="history-heading">
    <Typography component="h2" variant="h6" id="history-heading">Action history</Typography>
    {history.events.length === 0 ? <Typography color="text.secondary">No action events have been recorded.</Typography> :
      <Stack component="ol" className="workflow-history" divider={<Divider />}>
        {history.events.map((event) => <li key={event.id}>
          <Typography sx={{ fontWeight: 600 }}>{historyLabel(event)}</Typography>
          <Typography variant="body2" color="text.secondary">
            {event.actorName ?? event.actorId ?? (event.actorType === "system" ? "System" : event.actorType ?? "Unknown actor")}
            {" · "}<DateTime value={event.createdAt} />
          </Typography>
          {event.result?.body && <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {event.result.body}
          </Typography>}
          {event.result?.priority && <Typography variant="body2">Priority set to {event.result.priority}.</Typography>}
          {event.details?.cause === "stale_proposal" && <Typography variant="body2">
            The ticket changed before execution. The worker preserved the newer ticket version.
          </Typography>}
        </li>)}
      </Stack>}
    {history.hasMore && <Typography variant="body2" color="text.secondary">Showing the 100 most recent events.</Typography>}
  </section>;
}
