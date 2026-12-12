# Codex SDK spike

Can a TypeScript caller collect and check a one-file repair? This experiment is separate from the API, worker, ledger and web app. No migration or runtime configuration is required.

## Evidence and reproduction

From the repository root on Node 24, run `npm ci` and `npm run test:codex`. CI runs only this offline path. The [official TypeScript SDK](https://github.com/openai/codex/tree/main/sdk/typescript) requires Node 18+ and wraps a platform-specific CLI over JSONL. The pinned 0.177.3 dev dependency adds a sizable native download. Node 24 runs these TypeScript files directly.

The fixture uses Git with `-C` support (introduced in Git 1.8.5). Both temporary repositories use plain `git init` followed by `git symbolic-ref HEAD refs/heads/main`, so Git 2.28 and its `init -b` option are unnecessary. The compatibility test simulates an older CLI on the installed Git. The offline suite also passed on Linux with Git 2.27.0 and 2.56.1. For a `fixture` or `artifact` initialization failure, check the named Git operation and temporary directory permissions.

Verified offline with the real SDK and a **stand-in CLI** via codexPathOverride. The tests check prompt delivery, sandbox arguments, streamed item and usage parsing, error suppression, a successful patch, incorrect and unchanged output, and rejection of unexpected code. No API key was available. No live model edit, authenticated response, sandbox enforcement, actual latency, token count or bill has been verified.

Build with Docker BuildKit from a clean checkout. Only the listed inputs enter the build context. If npm requires a private CA, add `--secret id=npm_ca,src=/path/to/ca-bundle.crt` to docker build.

```bash
tar -cf - package.json package-lock.json scripts/codex |
  docker build -t jekro-spike -f scripts/codex/Dockerfile -
docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
  --entrypoint node jekro-spike --test spike.test.mjs
```

## Optional paid run

Use Bash on a trusted disposable Linux Docker host with outbound OpenAI access, no sensitive local services and support for the CLI's Linux sandbox. Use a dedicated restricted project API key with model access and billing enabled. Avoid shell tracing and CI. The runner reads stdin and passes apiKey to the SDK, which supplies CODEX_API_KEY to the CLI. It does not import a ChatGPT login or host Codex configuration. See [authentication](https://developers.openai.com/codex/auth/).

```bash
(
  set +x
  umask 077
  report=$(mktemp)
  echo "Private report in $report"
  read -rsp 'OpenAI project key: ' key || exit 1
  printf '%s' "$key" | docker run --rm -i --cap-drop ALL \
    --security-opt no-new-privileges jekro-spike --live > "$report"
)
```

Inspect the JSON locally. Expect exit zero and stage `passed` only after a completed turn, changed artifact and passing checks. The report includes the task, starting Git SHA, event/item kinds, elapsed milliseconds, available usage and unified patch. A dispatch failure can indicate CLI startup, authentication, timeout or sandbox issues. Check the image and account first. Never disable sandboxing to resolve a failure. Raw exception text, commands, transcripts and model prose are deliberately omitted because they may contain secrets. Delete the report when finished and revoke the temporary key.

The fixture commits a deterministic percent function missing its lower bound. The SDK uses startThread and runStreamed for one turn with a 120-second abort signal. Only a small regular file matching the requested expression vocabulary is eligible. The runner reconstructs a Git diff against the original in a separate index and tests negative, fractional, boundary and above-range values in a fresh Node process with an empty environment. A valid but differently formatted fix can be rejected. Other files are discarded, so this is not a full workspace audit. The test is independent of agent claims but shares a container and is unsuitable for hostile submissions.

## Boundaries and decisions

- Docker runs as a non-root user without host mounts, Docker socket, Git remotes or publishing credentials. The fixed prompt is the only supported input. The path guard prevents accidental direct invocation. Isolation depends on the documented Docker invocation.
- Workspace-write, no escalations, no web search, no shell network, restricted temporary writes and a minimal shell environment constrain commands. The CLI itself needs network and holds a credential. Container networking is not an egress allowlist. Same-user process inspection, sandbox vulnerabilities and compromised dependencies remain risks. Never supply real project files or unrelated credentials. Nested sandbox features may fail under Docker security profiles.
- The SDK reports input, cached input, cache writes, output and reasoning tokens when supplied. Check the account's actual model and [current rates](https://openai.com/api/pricing/). Charge uncached and cached input separately and avoid double-counting reasoning included in output. Confirm against billing. CLI defaults and retries can change costs. A timeout and budget alerts do not enforce a hard spend ceiling.
- Direct CLI invocation would require maintaining the event protocol. In-process worker execution would expose application secrets. The SDK plus disposable runner keeps the experiment small while preserving a future isolation boundary.

For an MVP, have a worker dispatch a pinned read-only source snapshot and bounded task to a disposable isolated job. Broker model credentials outside the agent, restrict egress, enforce resource and spend limits, and validate the complete patch in a separate offline job. Bind ledger approval to base SHA, patch digest and test evidence before a separate least-privilege publisher acts. Resolve cancellation, duplicate billing, artifact retention and stale-base handling before enabling real tickets. No publishing path is implemented here.
