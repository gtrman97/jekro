import { useEffect, useState } from "react";
import { Alert, Button, Stack, Typography } from "@mui/material";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import type { DemoSession } from "@jekro/shared";
import { ApiError, decideProposal, errorMessage, readPending } from "./api.ts";
import { actionLabels, ProposalPreview } from "./TicketAgentWorkflow.tsx";

export function PendingReviews({ session, onExpired, disabled }: {
  session: DemoSession; onExpired: () => void; disabled: boolean;
}) {
  const [after, setAfter] = useState<string | null>(null);
  const client = useQueryClient();
  const workspace = ["workspace", session.projectId];
  const reviews = useQuery({
    queryKey: [...workspace, "approvals", after],
    queryFn: ({ signal }) => readPending(session, signal, after),
    enabled: !disabled,
  });
  const decision = useMutation({
    mutationFn: (input: { id: string; hash: string; decision: "approve" | "reject" }) =>
      decideProposal(session, input.id, input.hash, input.decision),
    onSettled: () => client.invalidateQueries({ queryKey: workspace }),
  });
  const error = reviews.error ?? decision.error;
  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) onExpired();
  }, [error, onExpired]);
  const pending = reviews.data;
  const busy = disabled || reviews.isError || decision.isPending;
  return <Stack spacing={2}>
    <header className="page-title"><h1>Pending approvals</h1></header>
    {error && <Alert severity="error">{errorMessage(error)}</Alert>}
    {decision.isSuccess && <Alert severity="success" role="status">
      {decision.variables.decision === "approve" ? "Approved and queued for execution." : "Proposal rejected."}
    </Alert>}
    {reviews.isPending && <Typography role="status">Loading proposals…</Typography>}
    {pending?.proposals.length === 0 && <Typography>No pending changes on this page.</Typography>}
    {pending?.proposals.map((proposal) =>
      <Stack spacing={1.5} component="article" className="panel workflow-proposal" key={proposal.id}>
        <Typography component="h2" variant="h6">{proposal.ticketTitle}</Typography>
        <Typography>{actionLabels[proposal.actionType].title} · {proposal.proposerName}</Typography>
        <ProposalPreview proposal={proposal} current />
        <Typography color="text.secondary" variant="body2">
          Proposed against version {proposal.baseVersion} · Expires {new Date(proposal.expiresAt).toLocaleString()}
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: "wrap" }}>
          <Button variant="contained" disabled={busy} onClick={() =>
            decision.mutate({ id: proposal.id, hash: proposal.payloadHash, decision: "approve" })}>Approve proposal</Button>
          <Button color="error" disabled={busy} onClick={() =>
            decision.mutate({ id: proposal.id, hash: proposal.payloadHash, decision: "reject" })}>Reject proposal</Button>
          <Button component={Link} to={`/workspace/tickets/${proposal.ticketId}`}>View ticket</Button>
        </Stack>
      </Stack>)}
    <Stack direction="row">
      {after && <Button onClick={() => setAfter(null)}>First page</Button>}
      {pending?.nextCursor && <Button onClick={() => setAfter(pending.nextCursor)}>Next page</Button>}
      <Button disabled={disabled || reviews.isFetching} onClick={() => void reviews.refetch()}>Refresh</Button>
    </Stack>
  </Stack>;
}
