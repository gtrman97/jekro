import { useEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, MeasuringStrategy, pointerWithin, rectIntersection,
  useDraggable, useDroppable, useSensor, useSensors,
} from "@dnd-kit/core";
import type { KeyboardCoordinateGetter } from "@dnd-kit/core";
import { Alert, Box, Chip, CircularProgress, IconButton, Menu, MenuItem, Paper } from "@mui/material";
import DragIndicatorRounded from "@mui/icons-material/DragIndicatorRounded";
import MoreHorizRounded from "@mui/icons-material/MoreHorizRounded";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import type { DemoSession, ProjectOverview, TicketStatus, TicketSummary, UpdateTicketStatus } from "@jekro/shared";
import { ApiError, errorMessage, patchTicketStatus } from "./api.ts";
import { boardStatuses, groupTickets, statusMove } from "./board-data.ts";
import { statusLabels, totalTickets } from "./dashboard-data.ts";

const columnKeyboardCoordinates: KeyboardCoordinateGetter = (event, { context, currentCoordinates }) => {
  const direction = event.code === "ArrowLeft" ? -1 : event.code === "ArrowRight" ? 1 : 0;
  if (!direction) return;
  event.preventDefault();
  const index = boardStatuses.findIndex((status) => status === context.over?.id);
  const from = boardStatuses[index];
  const to = boardStatuses[index + direction];
  if (!from || !to) return;
  const source = context.droppableRects.get(from);
  const destination = context.droppableRects.get(to);
  if (source && destination) {
    return { x: currentCoordinates.x + destination.left - source.left, y: currentCoordinates.y };
  }
};

type Move = UpdateTicketStatus & { ticketId: string };

export function Board({ project, session, onExpired, disabled }: {
  project: ProjectOverview;
  session: DemoSession;
  onExpired: () => void;
  disabled: boolean;
}) {
  const client = useQueryClient();
  const workspaceKey = ["workspace", session.projectId];
  const mutationKey = [...workspaceKey, "move"];
  const [dragged, setDragged] = useState<TicketSummary | null>(null);
  const keyboardFocusTicket = useRef<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeyboardCoordinates }),
  );
  const move = useMutation({
    mutationKey,
    mutationFn: ({ ticketId, status, expectedVersion }: Move) =>
      patchTicketStatus(session, ticketId, { status, expectedVersion }),
    // Refresh even if navigation unmounts the board before the mutation settles.
    onSettled: () => client.invalidateQueries({ queryKey: workspaceKey }),
  });
  useEffect(() => {
    if (move.error instanceof ApiError && move.error.status === 401) onExpired();
  }, [move.error, onExpired]);

  const saving = useIsMutating({ mutationKey }) > 0;
  const canMove = project.mayUpdateTickets && !disabled && !saving;
  useEffect(() => {
    if (saving || !keyboardFocusTicket.current) return;
    const ticketId = keyboardFocusTicket.current;
    keyboardFocusTicket.current = null;
    if (canMove && document.activeElement === document.body) {
      document.getElementById(`board-handle-${ticketId}`)?.focus();
    }
  }, [canMove, move.status, saving]);

  const columns = groupTickets(project.tickets);
  const count = totalTickets(project.ticketCounts);
  function submit(ticket: TicketSummary | undefined, destination: unknown, keyboard = false) {
    const change = statusMove(ticket, destination);
    if (!canMove || !change || client.isMutating({ mutationKey })) return;
    if (keyboard) keyboardFocusTicket.current = change.ticketId;
    move.mutate(change);
  }
  function statusName(id: unknown) {
    const status = boardStatuses.find((value) => value === id);
    return status ? statusLabels[status] : undefined;
  }

  return <>
    <header className="page-title board-heading">
      <h1>Board</h1>
      <p>{project.name} · {count} {count === 1 ? "ticket" : "tickets"}</p>
    </header>
    {count > project.tickets.length && <Alert severity="info">
      Showing {project.tickets.length} of {count} tickets.
    </Alert>}
    {move.error && !(move.error instanceof ApiError && move.error.status === 401) &&
      <Alert severity="error" onClose={move.reset}>{errorMessage(move.error)}</Alert>}
    <div className="board-feedback" role="status">
      {saving ? <><CircularProgress size={13} /> Updating ticket status…</> :
        move.isSuccess ? `Moved to ${statusLabels[move.data.status]}.` : null}
    </div>
    <DndContext
      sensors={sensors}
      measuring={{ droppable: { strategy: MeasuringStrategy.BeforeDragging } }}
      collisionDetection={(args) => args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args)}
      accessibility={{
        screenReaderInstructions: {
          draggable: "Press Space or Enter to pick up the ticket. Use Left and Right arrows to choose a status, Space or Enter to drop, or Escape to cancel.",
        },
        announcements: {
          onDragStart: () => "Ticket picked up.",
          onDragOver: ({ over }) => statusName(over?.id) ?? "Outside the board columns.",
          onDragEnd: ({ over }) => statusName(over?.id) ? `Dropped over ${statusName(over?.id)}.` : "Drag ended outside a column.",
          onDragCancel: () => "Ticket movement canceled.",
        },
      }}
      onDragStart={({ active }) => setDragged(project.tickets.find(({ id }) => id === active.id) ?? null)}
      onDragCancel={() => setDragged(null)}
      onDragEnd={({ over, activatorEvent }) => {
        setDragged(null);
        submit(dragged ?? undefined, over?.id, activatorEvent.type === "keydown");
      }}
    >
      <Box className="board-scroll" role="region" aria-label="Ticket status columns" tabIndex={0}>
        <div className="board-grid">
          {boardStatuses.map((status) => (
            <Column key={status} status={status} count={project.ticketCounts[status] ?? 0}
              isDestination={Boolean(dragged && dragged.status !== status)}>
              {columns[status].length === 0 && <p className="board-empty">
                {dragged && dragged.status !== status ? "Drop here" : "No tickets"}
              </p>}
              {columns[status].map((ticket) => (
                <Card key={ticket.id} ticket={ticket} canMove={canMove}
                  pendingApproval={project.pendingTicketIds.includes(ticket.id)}
                  saving={saving && move.variables?.ticketId === ticket.id}
                  onMove={(destination) => submit(ticket, destination)} />
              ))}
            </Column>
          ))}
        </div>
      </Box>
      <DragOverlay dropAnimation={null}>
        {dragged && <Paper className="board-card board-overlay" elevation={6} aria-hidden="true">
          <span className="board-ticket-id">{dragged.id.slice(0, 8)}</span>
          <strong>{dragged.title}</strong>
        </Paper>}
      </DragOverlay>
    </DndContext>
  </>;
}

function Column({ status, count, isDestination, children }: {
  status: TicketStatus;
  count: number;
  isDestination: boolean;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return <Paper component="section" variant="outlined" ref={setNodeRef} aria-labelledby={`column-${status}`}
    className={`board-column ${status}`} data-drop-target={isDestination && isOver}>
    <header className="board-column-heading">
      <span className="status-dot" aria-hidden="true" />
      <h2 id={`column-${status}`}>{statusLabels[status]}</h2>
      <Chip size="small" label={count} aria-label={`${count} ${count === 1 ? "ticket" : "tickets"}`} />
    </header>
    <div className="board-cards">{children}</div>
  </Paper>;
}

function Card({ ticket, canMove, saving, pendingApproval, onMove }: {
  ticket: TicketSummary;
  canMove: boolean;
  saving: boolean;
  pendingApproval: boolean;
  onMove: (status: TicketStatus) => void;
}) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: ticket.id,
    disabled: !canMove,
  });
  function openMenu(event: MouseEvent<HTMLButtonElement>) {
    setMenu(event.currentTarget);
  }

  return <Paper component="article" variant="outlined" className="board-card" ref={setNodeRef}
    data-dragging={isDragging} aria-busy={saving}>
    <div className="board-card-meta">
      <span className="board-ticket-id" title={ticket.id}>{ticket.id.slice(0, 8)}</span>
      <div className="board-card-controls">
        <IconButton size="small" ref={setActivatorNodeRef} id={`board-handle-${ticket.id}`}
          className="board-handle" disabled={!canMove}
          {...attributes} {...listeners} aria-label={`Drag ${ticket.title}`} title="Drag ticket">
          <DragIndicatorRounded fontSize="small" />
        </IconButton>
        <IconButton size="small" disabled={!canMove} aria-label={`Move ${ticket.title}`}
          aria-haspopup="menu" aria-expanded={menu ? true : undefined} onClick={openMenu} title="Move ticket">
          <MoreHorizRounded fontSize="small" />
        </IconButton>
      </div>
    </div>
    <Link className="board-ticket-link" to={`/workspace/tickets/${ticket.id}`}>{ticket.title}</Link>
    {pendingApproval && <span className="board-approval">Pending approval</span>}
    <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}
      slotProps={{ list: { "aria-label": `Move ${ticket.title} to another status` } }}>
      {boardStatuses.filter((status) => status !== ticket.status).map((status) => (
        <MenuItem key={status} onClick={() => { setMenu(null); onMove(status); }}>{statusLabels[status]}</MenuItem>
      ))}
    </Menu>
  </Paper>;
}
