import { useCallback, useEffect, useState } from "react";
import { Alert, Button, CircularProgress, useMediaQuery } from "@mui/material";
import ArrowForwardRounded from "@mui/icons-material/ArrowForwardRounded";
import { AppearanceToggle } from "./AppearanceToggle.tsx";
import { Brand } from "./Brand.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { TypeAnimation } from "react-type-animation";
import type { DemoSession } from "@jekro/shared";
import { ApiError, demoAvailable, errorMessage, openDemo } from "./api.ts";
import { restoreSession, saveSession } from "./session.ts";
import { AccountAccess } from "./AccountAccess.tsx";
import { Workspace } from "./Workspace.tsx";

export function App() {
  const [current, setCurrent] = useState(() => restoreSession());
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const endSession = useCallback((expired = true) => {
    saveSession(undefined, null);
    setCurrent({ session: null, expired });
    queryClient.removeQueries({ queryKey: ["workspace"] });
    void navigate("/", { replace: true });
  }, [navigate, queryClient]);

  const { session, expired } = current;
  useEffect(() => {
    if (!session) return;
    const check = () => {
      if (Date.now() >= Date.parse(session.expiresAt)) endSession();
    };
    const timer = window.setTimeout(check, Math.max(0, Date.parse(session.expiresAt) - Date.now()));
    window.addEventListener("focus", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
    };
  }, [session, endSession]);

  const enter = (next: DemoSession) => {
    saveSession(undefined, next);
    setCurrent({ session: next, expired: false });
    queryClient.removeQueries({ queryKey: ["workspace"] });
    void navigate("/workspace", { replace: true });
  };
  const begin = useMutation({
    mutationFn: (previous?: DemoSession) => openDemo(previous),
    onSuccess: enter,
    onError: (error) => {
      if (error instanceof ApiError && error.status === 401) {
        endSession();
        begin.reset();
      }
    },
  });

  if (session) {
    return <Workspace
      session={session}
      onExpired={endSession}
      onReset={() => {
        if (session.username) endSession(false);
        else begin.mutate(session);
      }}
      resetPending={begin.isPending}
      resetError={begin.error}
    />;
  }
  return <Welcome
    expired={expired}
    enter={enter}
    start={() => begin.mutate(undefined)}
    pending={begin.isPending}
    error={begin.error}
  />;
}

const headlinePhrases = [
  "with AI agents in the loop.",
  "with humans in control.",
  "with every action recorded.",
  "from ticket to code.",
] as const;
const [firstHeadlinePhrase] = headlinePhrases;
const headlineSequence = headlinePhrases.flatMap((phrase) => [phrase, 2400, ""]);

function Welcome({ expired, start, pending, error, enter }: {
  enter: (session: DemoSession) => void;
  expired: boolean; start: () => void; pending: boolean; error: Error | null;
}) {
  const available = useQuery({ queryKey: ["demo-availability"], queryFn: demoAvailable });
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", { noSsr: true });
  const [headlineCycle, setHeadlineCycle] = useState(0);
  return <div className="welcome">
    <header className="welcome-header"><Brand /><div><AccountAccess enter={enter} /><AppearanceToggle /></div></header>
    <main className="welcome-main">
      <section className="welcome-card" aria-labelledby="welcome-title">
        <h1 id="welcome-title">
          Engineering work,
          <span className="sr-only"> {firstHeadlinePhrase}</span>
          <span className="welcome-headline-phrase" aria-hidden="true">
            {headlinePhrases.map((phrase) => (
              <span className="welcome-headline-spacer" key={phrase}>{phrase}</span>
            ))}
            {reducedMotion ? <span>{firstHeadlinePhrase}</span> : (
              <TypeAnimation
                key={headlineCycle}
                className="welcome-headline-typing"
                sequence={[
                  ...headlineSequence,
                  firstHeadlinePhrase,
                  // Restart only while mounted because the library does not cancel a running sequence.
                  (element) => {
                    if (element?.isConnected) setHeadlineCycle((cycle) => cycle + 1);
                  },
                ]}
                preRenderFirstString
                cursor={false}
                speed={{ type: "keyStrokeDelayInMs", value: 55 }}
                deletionSpeed={{ type: "keyStrokeDelayInMs", value: 34 }}
              />
            )}
          </span>
        </h1>
        <p>A shared workspace designed for Humans and AI agents to tackle engineering tickets together.</p>
        {expired && <Alert severity="info">Your session ended. Sign in or start a new demo.</Alert>}
        {error && <Alert severity="error">{errorMessage(error)}</Alert>}
        {available.isError && <Alert severity="error" action={
          <Button color="inherit" onClick={() => void available.refetch()}>Retry</Button>
        }>{errorMessage(available.error)}</Alert>}
        {available.data === false && <Alert severity="info">The demo is unavailable in this environment.</Alert>}
        <Button variant="contained" size="large" onClick={start}
          disabled={pending || available.data !== true}
          endIcon={pending || available.isPending ? <CircularProgress size={18} color="inherit" /> : <ArrowForwardRounded />}>
          {pending ? "Preparing workspace…" : "Try Demo"}
        </Button>
        <p className="welcome-note">No account required. Demo sessions last one hour.</p>
      </section>
    </main>
  </div>;
}
