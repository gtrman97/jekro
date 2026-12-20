import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Snackbar, TextField } from "@mui/material";
import { TicketFieldsSchema, TicketPrioritySchema, TicketStatusSchema } from "@jekro/shared";
import type { DemoSession, TicketDetail, EditTicket, ProjectOverview } from "@jekro/shared";
import { ApiError, deleteTicket, errorMessage, readMembers, saveTicket } from "./api.ts";
import { statusLabels } from "./dashboard-data.ts";

interface EditorProps {
  session: DemoSession;
  ticket?: TicketDetail;
  agents?: ProjectOverview["agents"] | undefined;
  disabled: boolean;
  onExpired: () => void;
}

export function TicketEditor({ session, ticket, agents, disabled, onExpired }: EditorProps) {
  const client = useQueryClient();
  const navigate = useNavigate();
  // Keep the displayed values and version together even if polling refreshes the parent.
  const [draft, setDraft] = useState<{ original: TicketDetail | undefined }>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const original = draft?.original;
  const canAssign = !!session.username && !!agents;
  const members = useQuery({
    queryKey: ["workspace", session.projectId, "members"],
    queryFn: ({ signal }) => readMembers(session, signal),
    enabled: canAssign && !!draft,
  });
  const choices = [
    ...(members.data ?? []).map(({ userId, username }) => ({
      label: username ?? userId, assignee: { kind: "user" as const, id: userId },
    })),
    ...(agents ?? []).filter(agent => agent.allowedActions.length).map(agent => ({
      label: agent.name + " (agent)", assignee: { kind: "agent" as const, id: agent.id },
    })),
  ];
  const label = ticket ? "Edit ticket" : "Create ticket";
  const save = useMutation({
    mutationFn: (fields: Omit<EditTicket, "expectedVersion">) => saveTicket(session,
      original ? { ...fields, expectedVersion: original.version } : { ...fields, assignee: fields.assignee ?? undefined }, original?.id),
    async onSuccess(saved) {
      await client.invalidateQueries({ queryKey: ["workspace", session.projectId] });
      setDraft(undefined);
      if (!original) void navigate(`/workspace/tickets/${saved.id}`);
    },
    async onError(error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      else await client.invalidateQueries({ queryKey: ["workspace", session.projectId] });
    },
  });
  const conflict = save.error instanceof ApiError && save.error.status === 409;
  return <>
    <Button variant="contained" size="small" disabled={disabled} onClick={() => {
      save.reset();
      setErrors({});
      setDraft({ original: ticket });
    }}>{label}</Button>
    {draft && <Dialog open fullWidth aria-labelledby="editor-title"
      onClose={() => { if (!save.isPending) setDraft(undefined); }}>
      <DialogTitle id="editor-title">{label}</DialogTitle>
      <DialogContent>
        <form id="ticket-editor" noValidate onSubmit={(event) => {
          event.preventDefault();
          if (disabled || save.isPending || conflict) return;
          const form = new FormData(event.currentTarget);
          const selected = form.get("assignee");
          form.delete("assignee");
          const fields = TicketFieldsSchema.safeParse(Object.fromEntries(form));
          if (!fields.success) {
            setErrors(Object.fromEntries(fields.error.issues.map((issue) => [issue.path[0], issue.message])));
            return;
          }
          setErrors({});
          const choice = choices.find(({ assignee }) => assignee.kind + ":" + assignee.id === selected);
          save.mutate({ ...fields.data, assignee: selected === "clear" ? null : choice?.assignee });
        }}>
          {(["title", "description", "acceptanceCriteria"] as const).map((name) =>
            <TextField key={name} fullWidth margin="normal" name={name} disabled={save.isPending}
              label={{ title: "Title", description: "Description", acceptanceCriteria: "Acceptance criteria" }[name]}
              required={name === "title"} multiline={name !== "title"} minRows={name === "title" ? undefined : 3}
              defaultValue={original?.[name] ?? ""} error={!!errors[name]}
              helperText={errors[name] ?? (name === "acceptanceCriteria" ? "Write one testable outcome per line." : undefined)} />)}
          <TextField fullWidth margin="normal" select label="Priority" name="priority" disabled={save.isPending}
            slotProps={{ select: { native: true } }} defaultValue={original?.priority ?? "normal"}>
            {TicketPrioritySchema.options.map((value) =>
              <option key={value} value={value}>{value[0]?.toUpperCase()}{value.slice(1)}</option>)}
          </TextField>
          <TextField fullWidth margin="normal" select label="Status" name="status" disabled={save.isPending}
            slotProps={{ select: { native: true } }} defaultValue={original?.status ?? "open"}>
            {TicketStatusSchema.options.map((value) =>
              <option key={value} value={value}>{statusLabels[value]}</option>)}
          </TextField>
          {canAssign && <TextField fullWidth margin="normal" select label="Assignee" name="assignee"
            slotProps={{ select: { native: true } }} defaultValue="" disabled={save.isPending}
            helperText={members.isError ? "Unable to load project members." : undefined}>
            <option value="">{original?.assignee ? "Keep current assignee" : "Unassigned"}</option>
            {original?.assignee && <option value="clear">Unassign</option>}
            {choices.map(({ label, assignee }) =>
              <option key={assignee.kind + assignee.id} value={assignee.kind + ":" + assignee.id}>{label}</option>)}
          </TextField>}
          {Object.keys(errors).length > 0 && <Alert severity="error">Check the highlighted fields.</Alert>}
          {save.error && <Alert severity="error">{conflict
            ? "This ticket changed. Copy your draft, cancel, then reopen Edit ticket to review the latest version."
            : errorMessage(save.error)}</Alert>}
        </form>
      </DialogContent>
      <DialogActions>
        <Button disabled={save.isPending} onClick={() => setDraft(undefined)}>Cancel</Button>
        <Button variant="contained" type="submit" form="ticket-editor" disabled={disabled || save.isPending || conflict}>
          {save.isPending ? "Saving…" : original ? "Save changes" : "Create ticket"}
        </Button>
      </DialogActions>
    </Dialog>}
    <Snackbar open={save.isSuccess} autoHideDuration={4000} onClose={() => save.reset()}
      message={ticket ? "Ticket updated" : "Ticket created"} />
  </>;
}

export function DeleteTicket({ session, ticket, disabled, onExpired }: EditorProps & { ticket: TicketDetail }) {
  const [target, setTarget] = useState<TicketDetail>();
  const client = useQueryClient();
  const navigate = useNavigate();
  const refresh = () => client.invalidateQueries({ queryKey: ["workspace", session.projectId] });
  const remove = useMutation({
    mutationFn: (snapshot: TicketDetail) => deleteTicket(session, snapshot),
    onSuccess() {
      void navigate("/workspace/tickets", { replace: true });
      void refresh();
    },
    onError(error) {
      if (error instanceof ApiError && error.status === 401) onExpired();
      else void refresh();
    },
  });
  return <>
    <Button color="error" disabled={disabled} onClick={() => {
      remove.reset();
      setTarget(ticket);
    }}>Delete ticket</Button>
    {target && <Dialog open aria-labelledby="delete-title" onClose={() => { if (!remove.isPending) setTarget(undefined); }}>
      <DialogTitle id="delete-title">Delete ticket?</DialogTitle>
      <DialogContent>
        <p>Remove “{target.title}” from the project’s active tickets? History is retained.
          Pending changes will be blocked. This cannot be undone.</p>
        {remove.error && <Alert severity="error">{errorMessage(remove.error)}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button disabled={remove.isPending} onClick={() => setTarget(undefined)}>Cancel</Button>
        <Button color="error" variant="contained" disabled={disabled || remove.isPending || remove.isError}
          onClick={() => remove.mutate(target)}>Confirm deletion</Button>
      </DialogActions>
    </Dialog>}
  </>;
}
