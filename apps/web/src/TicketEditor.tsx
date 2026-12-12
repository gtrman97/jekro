import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Snackbar, TextField } from "@mui/material";
import { TicketFieldsSchema, TicketPrioritySchema, TicketStatusSchema } from "@jekro/shared";
import type { DemoSession, TicketDetail, EditTicket } from "@jekro/shared";
import { ApiError, errorMessage, saveTicket } from "./api.ts";
import { statusLabels } from "./dashboard-data.ts";

interface EditorProps {
  session: DemoSession;
  ticket?: TicketDetail;
  disabled: boolean;
  onExpired: () => void;
}

export function TicketEditor({ session, ticket, disabled, onExpired }: EditorProps) {
  const client = useQueryClient();
  const navigate = useNavigate();
  // Keep the displayed values and version together even if polling refreshes the parent.
  const [draft, setDraft] = useState<{ original: TicketDetail | undefined }>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const original = draft?.original;
  const label = ticket ? "Edit ticket" : "Create ticket";
  const save = useMutation({
    mutationFn: (fields: Omit<EditTicket, "expectedVersion">) => saveTicket(session,
      original ? { ...fields, expectedVersion: original.version } : fields, original?.id),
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
          const fields = TicketFieldsSchema.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
          if (!fields.success) {
            setErrors(Object.fromEntries(fields.error.issues.map((issue) => [issue.path[0], issue.message])));
            return;
          }
          setErrors({});
          save.mutate(fields.data);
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
