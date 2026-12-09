import { Alert, Box, Button, Chip, CircularProgress, Divider, Stack, Typography } from "@mui/material";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import type { TicketAgentWorkflow as Workflow } from "@jekro/shared";
import { inFlight, proposalState, workflowPollingInterval } from "./agent-workflow-data.ts";
import { statusLabels } from "./dashboard-data.ts";

type Proposal = Workflow["proposals"][number];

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
  run: () => void;
  approve: (proposal: Proposal) => void;
  refresh: () => void;
}) {
  const currentVersionProposed = workflow.proposals.some((proposal) => proposal.baseVersion === workflow.ticket.version);
  const mayRun = workflow.agent && mayApprove && workflow.ticket.status === "open" && !currentVersionProposed;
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
        <Button variant="contained" onClick={run} disabled={!mayRun || disabled || busy}
          startIcon={running ? <CircularProgress size={16} color="inherit" /> : undefined}>
          {running ? "Running agent…" : "Run Agent"}
        </Button>
      </Stack>}
      {workflow.agent && workflow.ticket.status !== "open" &&
        <Typography variant="body2" color="text.secondary">The scripted agent runs on Open tickets.</Typography>}
      {workflow.proposals.length === 0 &&
        <Typography color="text.secondary">{workflow.agent && mayRun
          ? "Run the agent to prepare a status change for review." : "No agent actions have been proposed for this ticket."}</Typography>}
      {workflow.proposals.map((proposal) => {
        const state = proposalState(proposal, workflow.ticket.version, staleId === proposal.id);
        return <Box key={proposal.id} component="article" className="workflow-proposal" aria-label="Status change proposal">
          <Stack spacing={1.5}>
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
              <Typography component="h3" sx={{ fontWeight: 700 }}>Change ticket status</Typography>
              <Chip size="small" label={state} color={state === "Executed" ? "success" : "default"}
                className={state === "Awaiting approval" ? "proposal-awaiting" : undefined} />
            </Stack>
            <dl className="workflow-preview">
              <div><dt>{proposal.baseVersion === workflow.ticket.version ? "Current status" : "Status at proposal"}</dt>
                <dd>{statusLabels[proposal.preview.status.from]}</dd></div>
              <div><dt>Proposed status</dt><dd>{statusLabels[proposal.payload.status]}</dd></div>
            </dl>
            <Typography variant="body2" color="text.secondary">
              Proposed by {proposal.proposerName} · <DateTime value={proposal.createdAt} />
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Expected ticket version {proposal.baseVersion}
              {proposal.status === "proposed" && <> · {proposal.expired ? "Expired" : "Expires"} <DateTime value={proposal.expiresAt} /></>}
            </Typography>
            {state === "Stale" && <Alert severity="warning">
              This proposal is stale because the ticket changed after it was proposed. The newer ticket status is preserved.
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
  action_proposed: "Agent proposed a status change",
  action_approved: "Reviewer approved the change and queued execution",
  action_executing: "Worker started execution",
  action_succeeded: "Worker changed the ticket status",
  action_failed: "Execution failed",
  action_expired: "Proposal expired",
  action_rejected: "Proposal rejected",
  job_attempt_failed: "Worker scheduled an execution retry",
  job_dead_lettered: "Execution needs review after repeated failures",
};

export function TicketActionHistory({ history }: {
  history: Awaited<ReturnType<typeof import("./api.ts").readAgentWorkflow>>["history"];
}) {
  return <section className="panel workflow-panel" aria-labelledby="history-heading">
    <Typography component="h2" variant="h6" id="history-heading">Action history</Typography>
    {history.events.length === 0 ? <Typography color="text.secondary">No action events have been recorded.</Typography> :
      <Stack component="ol" className="workflow-history" divider={<Divider />}>
        {history.events.map((event) => <li key={event.id}>
          <Typography sx={{ fontWeight: 600 }}>{historyLabels[event.eventType] ?? event.eventType.replaceAll("_", " ")}</Typography>
          <Typography variant="body2" color="text.secondary">
            {event.actorName ?? event.actorId ?? (event.actorType === "system" ? "System" : event.actorType ?? "Unknown actor")}
            {" · "}<DateTime value={event.createdAt} />
          </Typography>
          {event.details?.cause === "stale_proposal" && <Typography variant="body2">
            The ticket changed before execution. The worker preserved the newer status.
          </Typography>}
        </li>)}
      </Stack>}
    {history.hasMore && <Typography variant="body2" color="text.secondary">Showing the 100 most recent events.</Typography>}
  </section>;
}
