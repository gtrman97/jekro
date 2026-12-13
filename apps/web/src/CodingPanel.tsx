import type { DemoSession } from "@jekro/shared";
import { Alert, AlertTitle, Box, Button, Chip, Stack, Typography } from "@mui/material";
import { amber } from "@mui/material/colors";
import { darken } from "@mui/material/styles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, dispatchCoding, errorMessage, readCoding } from "./api.ts";

const labels = { queued: "Queued", running: "Running", succeeded: "Completed", failed: "Failed" };
const failures = {
  simulation_failed: "The simulation failed or returned an invalid result. Start a new run to try again.",
  interrupted: "The worker was interrupted repeatedly. Check worker availability before trying again.",
  session_ended: "The demo session ended.",
};
const active = (run: { state: string }) => run.state === "queued" || run.state === "running";

export function CodingPanel({ session, ticketId, version, disabled, mayRun, onExpired }: {
  session: DemoSession; ticketId: string; version: number; disabled: boolean; mayRun: boolean; onExpired: () => void;
}) {
  const client = useQueryClient();
  const workspace = ["workspace", session.projectId];
  const queryKey = [...workspace, "coding", ticketId];
  const history = useQuery({
    queryKey, enabled: !disabled, retry: false,
    queryFn: ({ signal }) => readCoding(session, ticketId, signal),
    refetchInterval: ({ state }) => !state.error && state.data?.some(active) ? 1000 : false,
  });
  const dispatch = useMutation({
    mutationFn: (requestId: string) => dispatchCoding(session, ticketId, version, requestId),
    retry: (count, error) => count === 0 && error instanceof TypeError,
    onSettled: (_, error) => client.invalidateQueries({ queryKey: error ? workspace : queryKey }),
  });
  const error = history.error ?? dispatch.error;
  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) onExpired();
  }, [error, onExpired]);

  return <section className="panel workflow-panel" aria-labelledby="coding-heading">
    <Stack spacing={2} sx={{ overflowWrap: "anywhere" }}>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={2} sx={{ justifyContent: "space-between", alignItems: { sm: "center" } }}>
        <div>
          <Typography component="h2" variant="h6" id="coding-heading">Coding agent</Typography>
          <Typography variant="body2" color="text.secondary">Simulated provider · No repository access or publishing</Typography>
        </div>
        {mayRun && <Button variant="outlined" disabled={disabled || !history.data || history.isError ||
          dispatch.isPending || history.data.some(active)} onClick={() => dispatch.mutate(crypto.randomUUID())}>
          Start simulated task
        </Button>}
      </Stack>
      {error && <Alert severity="error" action={<Button color="inherit" onClick={() => {
        dispatch.reset();
        void history.refetch();
      }}>Refresh</Button>}>{errorMessage(error)}</Alert>}
      {history.isPending && <span role="status">Loading executions…</span>}
      {history.data?.length === 0 && <Typography color="text.secondary">No coding tasks yet.</Typography>}
      {history.data?.map((run) => <article key={run.id} className="workflow-proposal">
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap", alignItems: "center" }}>
            <Chip role="status" size="small" label={labels[run.state]} color={run.result ? "success" : "default"} />
            <Typography variant="body2">Version {run.task.baseVersion} · Queued {new Date(run.createdAt).toLocaleString()}
              {run.durationMs !== null && ` · ${run.durationMs} ms`}</Typography>
          </Stack>
          {run.task.baseVersion < version && <Alert severity="warning" variant="outlined"
            sx={(theme) => ({
              color: "text.primary",
              borderWidth: 2,
              // Darken amber on white to keep the outline and icon above 3:1 contrast.
              "--snapshot-accent": darken(amber[500], 0.32),
              ...theme.applyStyles("dark", { "--snapshot-accent": amber[400] }),
              borderColor: "var(--snapshot-accent)",
              "& .MuiAlert-icon": { color: "var(--snapshot-accent)", opacity: 1 },
            })}>
            <AlertTitle sx={{ fontWeight: 700 }}>Ticket updated since execution</AlertTitle>
            <p>This implementation was generated using version {run.task.baseVersion} of the ticket. Review it against
            the current requirements (version {version}) before proceeding.</p>
          </Alert>}
          {run.failure && <Alert severity="error">{failures[run.failure]}</Alert>}
          {run.result && <>
            <Typography>{run.result.summary}</Typography>
            <Box component="pre" aria-label="Proposed diff" sx={{ bgcolor: "action.hover", p: 1.5, borderRadius: 1,
              whiteSpace: "pre-wrap", fontSize: ".85rem", lineHeight: 1.6 }}>{run.result.diff}</Box>
            <Typography variant="body2">Validation · {run.result.validation}</Typography>
          </>}
          <details><summary>Task snapshot and timing</summary>
            <Typography variant="body2" color="text.secondary">
              {run.startedAt && `Started ${new Date(run.startedAt).toLocaleString()}`}
              {run.finishedAt && ` · Finished ${new Date(run.finishedAt).toLocaleString()}`}
            </Typography>
            <Typography sx={{ whiteSpace: "pre-wrap" }}>{[run.task.title, run.task.description, run.task.acceptanceCriteria].join("\n\n")}</Typography>
          </details>
        </Stack>
      </article>)}
    </Stack>
  </section>;
}
