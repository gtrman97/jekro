import { useEffect, useState } from "react";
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
import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, Navigate, Route, Routes, useParams } from "react-router";
import type { DemoSession, ProjectOverview, TicketStatus } from "@jekro/shared";
import { ApiError, errorMessage, readProject, readTicket } from "./api.ts";
import { AppearanceToggle } from "./AppearanceToggle.tsx";
import { Board } from "./Board.tsx";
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
      </nav>
      <div className="sidebar-profile">
        <span className="avatar" aria-hidden="true">DR</span>
        <div><strong>Demo reviewer</strong><small>Project manager</small></div>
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
          <Button size="small" startIcon={<RefreshRounded />} onClick={() => setConfirmReset(true)} disabled={resetPending}>
            {resetPending ? "Resetting…" : "Reset demo"}
          </Button>
        </div>
      </header>
      <main id="workspace-main" className="workspace-main" tabIndex={-1}>
        {resetError && <Alert severity="error">{errorMessage(resetError)}</Alert>}
        {project.isPending && <Loading label="Loading project" />}
        {project.isError && <Failure error={project.error} retry={() => void project.refetch()} />}
        {project.data && <Routes>
          <Route path="/workspace" element={<Dashboard project={project.data} />} />
          <Route path="/workspace/board" element={<Board key={session.projectId} project={project.data}
            session={session} onExpired={onExpired} disabled={resetPending || project.isError} />} />
          <Route path="/workspace/tickets" element={<TicketList project={project.data} standalone />} />
          <Route path="/workspace/tickets/:ticketId" element={<TicketDetail session={session} onExpired={onExpired} />} />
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

function Dashboard({ project }: { project: ProjectOverview }) {
  return <>
    <header className="project-hero">
      <div className="hero-kicker"><FolderOpenOutlined fontSize="small" /> Demo project</div>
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

function TicketDetail({ session, onExpired }: { session: DemoSession; onExpired: () => void }) {
  const { ticketId = "" } = useParams();
  const ticket = useQuery({
    queryKey: ["workspace", session.projectId, "ticket", ticketId],
    queryFn: ({ signal }) => readTicket(session, ticketId, signal),
  });
  useUnauthorized(ticket.error, onExpired);
  return <>
    <Button component={Link} to="/workspace/tickets" startIcon={<ArrowBackRounded />}>Back to tickets</Button>
    {ticket.isPending && <Loading label="Loading ticket" />}
    {ticket.isError && <Failure error={ticket.error} retry={() => void ticket.refetch()} />}
    {ticket.data && <section className="panel ticket-detail">
      <h1>{ticket.data.title}</h1>
      <dl>
        <div><dt>Status</dt><dd><Status status={ticket.data.status} /></dd></div>
        <div><dt>Version</dt><dd>{ticket.data.version}</dd></div>
      </dl>
    </section>}
  </>;
}
