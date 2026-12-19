import { useState } from "react";
import { Alert, Button, Dialog, DialogContent, DialogTitle, Stack, TextField, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import type { AccountSession, DemoSession } from "@jekro/shared";
import { accountsAvailable, createProject, errorMessage, readProjects, signIn } from "./api.ts";

export function AccountAccess({ enter }: { enter: (session: DemoSession) => void }) {
  const enabled = useQuery({ queryKey: ["accounts-enabled"], queryFn: accountsAvailable });
  const [open, setOpen] = useState(false);
  return enabled.data ? <>
    <Button onClick={() => setOpen(true)}>Sign in</Button>
    {open && <AccessDialog enter={enter} close={() => setOpen(false)} />}
  </> : null;
}

function AccessDialog({ enter, close }: { enter: (session: DemoSession) => void; close: () => void }) {
  const [register, setRegister] = useState(false);
  const [account, setAccount] = useState<AccountSession>();
  const [after, setAfter] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const projects = useQuery({
    queryKey: ["workspace", "projects", account?.user.id, after],
    queryFn: ({ signal }) => account ? readProjects(account, signal, after) : [],
    enabled: !!account,
  });
  function select(projectId: string) {
    if (account) enter({ projectId, token: account.token, expiresAt: account.expiresAt, username: account.user.username });
  }
  async function submit(form: HTMLFormElement) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const data = new FormData(form);
      if (account) select((await createProject(account, String(data.get("name")))).id);
      else setAccount(await signIn(register, String(data.get("username")), String(data.get("password"))));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setPending(false);
    }
  }

  const title = register ? "Create account" : "Sign in";
  return <Dialog open fullWidth maxWidth="xs" aria-labelledby="access-title" onClose={close}>
    <DialogTitle id="access-title">{account ? "Projects" : title}</DialogTitle>
    <DialogContent>
      <Stack component="form" spacing={2} sx={{ pt: 1 }} onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}>
        {account ? <>
          {projects.isError && <Alert severity="error">{errorMessage(projects.error)}</Alert>}
          {projects.data?.map((project) =>
            <Button key={project.id} variant="outlined" onClick={() => select(project.id)}>{project.name}</Button>)}
          {after && <Button onClick={() => setAfter(undefined)}>First page</Button>}
          {projects.data?.length === 100 && <Button onClick={() => setAfter(projects.data?.at(-1)?.id)}>Next page</Button>}
          <TextField name="name" label="New project name" required />
          <Typography variant="body2">New projects automatically approve granted comment, priority, status and assignment actions.</Typography>
          <Button type="submit" variant="contained" disabled={pending}>Create project</Button>
        </> : <>
          <TextField name="username" label="Username" autoComplete="username" required
            helperText={register ? "3–40 letters, digits, underscores or hyphens" : ""} />
          <TextField name="password" label="Password" type="password" required
            autoComplete={register ? "new-password" : "current-password"} helperText={register ? "12–256 characters" : ""} />
          <Button type="submit" variant="contained" disabled={pending}>{title}</Button>
          <Button disabled={pending} onClick={() => { setError(""); setRegister(!register); }}>
            {register ? "Use an existing account" : "Create account"}
          </Button>
        </>}
        {error && <Alert severity="error">{error}</Alert>}
        <Button onClick={close}>Cancel</Button>
      </Stack>
    </DialogContent>
  </Dialog>;
}
