import { PendingReviews } from "./PendingReviews.tsx";
import { CodingPanel } from "./CodingPanel.tsx";
import type { InternalAction } from "@jekro/shared";
import { useEffect, useRef, useState } from "react";
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Skeleton,
} from "@mui/material";
import ArrowBackRounded from "@mui/icons-material/ArrowBackRounded";
import ChevronRightRounded from "@mui/icons-material/ChevronRightRounded";
import ViewKanbanOutlined from "@mui/icons-material/ViewKanbanOutlined";
import DashboardOutlined from "@mui/icons-material/DashboardOutlined";
import FactCheckOutlined from "@mui/icons-material/FactCheckOutlined";
import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import ListAltOutlined from "@mui/icons-material/ListAltOutlined";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, NavLink, Navigate, Route, Routes, useParams } from "react-router";
import type { DemoSession, ProjectOverview, TicketStatus } from "@jekro/shared";
import { ApiError, decideProposal, errorMessage, readAgentWorkflow, readProject, runDemoAgent } from "./api.ts";
import { inFlight, workflowPollingInterval } from "./agent-workflow-data.ts";
import { TicketActionHistory, TicketAgentWorkflow } from "./TicketAgentWorkflow.tsx";
import { AppearanceToggle } from "./AppearanceToggle.tsx";
import { Board } from "./Board.tsx";
import { DeleteTicket, TicketEditor } from "./TicketEditor.tsx";
import { Brand } from "./Brand.tsx";
import { statusLabels, totalTickets } from "./dashboard-data.ts";

export function Workspace({ session, onExpired, onReset, resetPending, resetError }: {
  session: DemoSession;
  onExpired: () => void;
  onReset: () => void;
  resetPending: boolean;
  resetError: Error | null;
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const project = useQuery({
    queryKey: ["workspace", session.projectId],
    queryFn: ({ signal }) => readProject(session, signal),
    enabled: !resetPending,
    refetchInterval: (query) => query.state.error instanceof ApiError && query.state.error.status === 401
      ? false : workflowPollingInterval(query.state.data?.lastInFlightApprovalAt),
  });
  useUnauthorized(project.error, onExpired);

  return <div className="workspace">
    <a href="#workspace-main" className="skip-link">Skip to content</a>
    <aside className="sidebar">
      <Brand />
      <nav aria-label="Workspace">
        <span className="sidebar-label">Workspace</span>
        <NavLink to="/workspace" end><DashboardOutlined fontSize="small" /> Overview</NavLink>
        <NavLink to="/workspace/board"><ViewKanbanOutlined fontSize="small" /> Board</NavLink>
        <NavLink to="/workspace/tickets"><ListAltOutlined fontSize="small" /> Tickets</NavLink>
        {project.data?.mayApprove && <NavLink to="/workspace/approvals"><FactCheckOutlined fontSize="small" /> Approvals</NavLink>}
      </nav>
      <div className="sidebar-profile">
        <span className="avatar" aria-hidden="true">{session.username?.slice(0, 2).toUpperCase() ?? "DR"}</span>
        <div><strong>{session.username ?? "Demo reviewer"}</strong><small>{session.username ? "Signed in" : "Project manager"}</small></div>
      </div>
    </aside>

    <div className="workspace-body">
      <header className="topbar">
        <div className="breadcrumb">
          <FolderOpenOutlined fontSize="small" />
          <span>{project.data?.name ?? "Demo workspace"}</span>
        </div>
        <div className="topbar-actions">
          <AppearanceToggle />
          {session.username ? <Button size="small" onClick={onReset}>Sign out</Button> :
          <Button size="small" startIcon={<RefreshRounded />} onClick={() => setConfirmReset(true)} disabled={resetPending}>
            {resetPending ? "Resetting…" : "Reset demo"}
          </Button>}
        </div>
      </header>
      <main id="workspace-main" className="workspace-main" tabIndex={-1}>
        {project.data && <div className="ticket-tools"><TicketEditor agents={project.data.mayUpdateTickets ? project.data.agents : undefined} session={session} onExpired={onExpired}
          disabled={resetPending || project.isError} /></div>}
        {resetError && <Alert severity="error">{errorMessage(resetError)}</Alert>}
        {project.isPending && <Loading label="Loading project" />}
        {project.isError && <Failure error={project.error} retry={() => void project.refetch()} />}
        {project.data && <Routes>
          <Route path="/workspace" element={<Dashboard project={project.data} demo={!session.username} />} />
          {project.data.mayApprove && <Route path="/workspace/approvals" element={
            <PendingReviews key={session.projectId} session={session} onExpired={onExpired} disabled={resetPending || project.isError} />
          } />}
          <Route path="/workspace/board" element={<Board key={session.projectId} project={project.data}
            session={session} onExpired={onExpired} disabled={resetPending || project.isError} />} />
          <Route path="/workspace/tickets" element={<TicketList project={project.data} standalone />} />
          <Route path="/workspace/tickets/:ticketId" element={<TicketDetailRoute session={session} onExpired={onExpired}
            agents={project.data.agents} mayUpdateTickets={project.data.mayUpdateTickets} mayApprove={project.data.mayApprove} disabled={resetPending || project.isError} />} />
          <Route path="*" element={<Navigate to="/workspace" replace />} />
        </Routes>}
      </main>
    </div>
    <Dialog open={confirmReset} onClose={() => setConfirmReset(false)} aria-labelledby="reset-title">
      <DialogTitle id="reset-title">Reset your demo?</DialogTitle>
      <DialogContent><DialogContentText>
        This ends your current session and opens a fresh sample workspace.
      </DialogContentText></DialogContent>
      <DialogActions>
        <Button autoFocus onClick={() => setConfirmReset(false)}>Cancel</Button>
        <Button variant="contained" onClick={() => { setConfirmReset(false); onReset(); }}>Reset demo</Button>
      </DialogActions>
    </Dialog>
  </div>;
}

function useUnauthorized(error: Error | null, onExpired: () => void) {
  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) onExpired();
  }, [error, onExpired]);
}

function Loading({ label }: { label: string }) {
  return <div className="loading" role="status">
    <span className="sr-only">{label}</span>
    <Skeleton variant="rounded" height={112} />
    <Skeleton variant="rounded" height={100} />
    <Skeleton variant="rounded" height={210} />
  </div>;
}

function Failure({ error, retry }: { error: Error; retry: () => void }) {
  return <Alert severity="error" action={<Button color="inherit" onClick={retry}>Retry</Button>}>
    {errorMessage(error)}
  </Alert>;
}

function Dashboard({ project, demo }: { project: ProjectOverview; demo: boolean }) {
  return <>
    <header className="project-hero">
      <div className="hero-kicker"><FolderOpenOutlined fontSize="small" /> {demo ? "Demo project" : "Project"}</div>
      <h1>{project.name}</h1>
      <p>Track engineering tickets and see where agent work needs review.</p>
    </header>

    <section className="summary" aria-label="Ticket status summary">
      {(Object.entries(statusLabels) as [TicketStatus, string][]).map(([status, label]) => (
        <article key={status} className="panel metric">
          <div><span className={`status-dot ${status}`} />{label}</div>
          <strong>{project.ticketCounts[status] ?? 0}</strong>
        </article>
      ))}
    </section>

    <div className="dashboard-grid">
      <TicketList project={project} />
      <section className="panel agent-panel" aria-labelledby="agents-heading">
        <header className="panel-heading">
          <h2 id="agents-heading">Agent workflow</h2>
        </header>
        <div className="agent-content">
          <div className="approval">
            <span className="tile-icon"><FactCheckOutlined fontSize="small" /></span>
            <div><strong>Pending approvals</strong><small>{project.mayApprove ? "Reviewer access" : "Read-only access"}</small></div>
            <b>{project.pendingApprovals}</b>
          </div>
          <h3>Active agents</h3>
          {project.agents.length === 0 && <p className="empty-text">No active agents in this project.</p>}
          {project.agents.map((agent) => <div className="agent" key={agent.id}>
            <span className="tile-icon"><SmartToyOutlined fontSize="small" /></span>
            <div>
              <strong>{agent.name}</strong>
              <small>{agent.allowedActions.length ? agent.allowedActions.join(", ") : "No action grants"}</small>
            </div>
          </div>)}
        </div>
      </section>
    </div>
  </>;
}

function TicketList({ project, standalone = false }: { project: ProjectOverview; standalone?: boolean }) {
  const total = totalTickets(project.ticketCounts);
  return <>
    {standalone && <header className="page-title"><h1>Tickets</h1><p>{project.name}</p></header>}
    <section className="panel ticket-panel" aria-labelledby="ticket-heading">
      <header className="panel-heading">
        <div><h2 id="ticket-heading">{standalone ? "Project tickets" : "Tickets"}</h2><small>
          {total > project.tickets.length ? `Showing ${project.tickets.length} of ${total}` : `${total} ${total === 1 ? "ticket" : "tickets"}`}
        </small></div>
        {!standalone && <Button component={Link} to="/workspace/tickets" size="small" endIcon={<ChevronRightRounded />}>
          View tickets
        </Button>}
      </header>
      {project.tickets.length === 0 ? <p className="empty-text ticket-empty">There are no tickets in this project.</p> :
        <ul className="ticket-list" aria-label="Project tickets">
          {project.tickets.map((ticket) => (
            <li key={ticket.id}>
              <Link to={`/workspace/tickets/${ticket.id}`}>
                <span className="ticket-title">{ticket.title}</span>
                <Status status={ticket.status} />
                <ChevronRightRounded className="ticket-arrow" fontSize="small" />
              </Link>
            </li>
          ))}
        </ul>}
    </section>
  </>;
}

function Status({ status }: { status: TicketStatus }) {
  return <span className={`ticket-status ${status}`}><span className="status-dot" />{statusLabels[status]}</span>;
}

interface TicketDetailProps {
  agents: ProjectOverview["agents"];
  session: DemoSession;
  onExpired: () => void;
  mayApprove: boolean;
  mayUpdateTickets: boolean;
  disabled: boolean;
}

function TicketDetailRoute(props: TicketDetailProps) {
  const { ticketId = "" } = useParams();
  return <TicketDetail key={`${props.session.projectId}/${ticketId}`} {...props} ticketId={ticketId} />;
}

type WorkflowCommand = { version: number; actionType: InternalAction } | { id: string; payloadHash: string; decision: "approve" | "reject" };

function TicketDetail({ agents, session, onExpired, mayApprove, mayUpdateTickets, disabled, ticketId }: TicketDetailProps & { ticketId: string }) {
  const client = useQueryClient();
  const submitting = useRef(false);
  const workspaceKey = ["workspace", session.projectId];
  const workflow = useQuery({
    queryKey: [...workspaceKey, "ticket", ticketId],
    queryFn: ({ signal }) => readAgentWorkflow(session, ticketId, signal),
    enabled: !disabled,
    refetchInterval: ({ state }) => {
      if (state.error instanceof ApiError && state.error.status === 401) return false;
      return state.data?.proposals.some((proposal) =>
        inFlight(proposal) && workflowPollingInterval(proposal.approvedAt)) ? 2_000 : false;
    },
  });
  const command = useMutation({
    mutationFn: (request: WorkflowCommand) => "version" in request
      ? runDemoAgent(session, ticketId, request.version, request.actionType)
      : decideProposal(session, request.id, request.payloadHash, request.decision),
    async onSettled() {
      try {
        await client.invalidateQueries({ queryKey: workspaceKey });
      } finally {
        submitting.current = false;
      }
    },
  });
  useUnauthorized(workflow.error, onExpired);
  useUnauthorized(command.error, onExpired);
  const submit = (request: WorkflowCommand) => {
    if (submitting.current || disabled || workflow.isError) return;
    submitting.current = true;
    command.mutate(request);
  };
  const approval = command.variables && "id" in command.variables ? command.variables : undefined;
  const staleId = command.error instanceof ApiError && command.error.code === "stale_proposal" ? approval?.id : undefined;
  const data = workflow.data;

  return <>
    <Button component={Link} to="/workspace/tickets" startIcon={<ArrowBackRounded />}>Back to tickets</Button>
    {workflow.isPending && <Loading label="Loading ticket" />}
    {workflow.isError && <Failure error={workflow.error} retry={() => void workflow.refetch()} />}
    {command.error && !staleId && <Alert severity="error">{errorMessage(command.error)}</Alert>}
    {data && <>
      <section className="panel ticket-detail">
        <h1>{data.ticket.title}</h1>
        <dl>
          <div><dt>Status</dt><dd><Status status={data.ticket.status} /></dd></div>
          <div><dt>Priority</dt><dd>{data.ticket.priority.charAt(0).toUpperCase() + data.ticket.priority.slice(1)}</dd></div>
          <div><dt>Version</dt><dd>{data.ticket.version}</dd></div>
        </dl>
        {data.ticket.assignee && <p>Assigned to {data.ticket.assignee.kind} · {data.ticket.assignee.id}</p>}
        {data.ticket.parentId && <Button component={Link} to={`/workspace/tickets/${data.ticket.parentId}`}>View parent ticket</Button>}
        <h2>Description</h2><p>{data.ticket.description || "No description yet."}</p>
        <h2>Acceptance criteria</h2><p>{data.ticket.acceptanceCriteria || "No criteria yet."}</p>
        {mayUpdateTickets && <TicketEditor agents={agents} ticket={data.ticket} session={session} onExpired={onExpired}
          disabled={disabled || workflow.isError || command.isPending} />}
        {mayApprove && <DeleteTicket ticket={data.ticket} session={session} onExpired={onExpired}
          disabled={disabled || workflow.isError || command.isPending} />}
      </section>
      <TicketAgentWorkflow workflow={data} mayApprove={mayApprove} disabled={disabled || workflow.isError}
        busy={command.isPending} running={command.isPending && !approval}
        approving={command.isPending && approval?.decision === "approve" ? approval.id : undefined} staleId={staleId}
        run={(actionType) => submit({ version: data.ticket.version, actionType })}
        decide={({ id, payloadHash }, decision) => submit({ id, payloadHash, decision })}
        refresh={() => void client.invalidateQueries({ queryKey: workspaceKey })} />
      <CodingPanel session={session} ticketId={ticketId} version={data.ticket.version} mayRun={mayUpdateTickets}
        disabled={disabled || workflow.isError} onExpired={onExpired} />
      <TicketActionHistory history={data.history} />
    </>}
  </>;
}
