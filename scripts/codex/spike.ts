import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Codex, type Usage } from "@openai/codex-sdk";

const task = "Fix percent.mjs to clamp finite x to [0,100], preserving fractions. " +
  "Only replace the return expression using x, 0, 100, Math.min and Math.max. " +
  "Keep formatting. Do not add files, commit or publish.";
const original = "export function percent(x) { return Math.min(100, x); }\n";

// Accept only a tiny expression vocabulary. Never run arbitrary repository scripts.
function isAllowed(source: string) {
  return /^export function percent\(x\) \{ return (?:Math\.min|Math\.max|x|100|0|[ (),]){1,100}; \}\n$/.test(source);
}

export function check(source: string) {
  if (!isAllowed(source)) {
    throw new Error("unexpected implementation");
  }
  const cases = [[-4, 0], [0, 0], [3.25, 3.25], [100, 100], [101, 100]];
  const test = `for (const [x, expected] of ${JSON.stringify(cases)}) {
    if (percent(x) !== expected) process.exit(1);
  }`;
  execFileSync(process.execPath, ["--input-type=module", "-e", source + test],
    { env: {}, stdio: "ignore", timeout: 3000 });
}

export async function run(client: Codex) {
  const root = mkdtempSync(join(tmpdir(), "percent-"));
  const repo = join(root, "repo");
  const file = join(repo, "percent.mjs");
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: root, stdio: "pipe", encoding: "utf8", env: {
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_DATE: "2025-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2025-01-01T00:00:00Z",
    },
  }).trimEnd();
  const activity: string[] = [];
  let usage: Usage | undefined;
  let baseline = "";
  let diff = "";
  let stage = "fixture";
  function initialize(directory: string, phase: string) {
    stage = phase + ": git init";
    git("init", "-q", directory);
    stage = phase + ": git symbolic-ref";
    git("-C", directory, "symbolic-ref", "HEAD", "refs/heads/main");
    stage = phase;
  }
  const start = Date.now();
  try {
    initialize(repo, "fixture");
    writeFileSync(file, original);
    git("-C", repo, "add", "percent.mjs");
    git("-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
      "commit", "-qm", "Broken lower bound");
    baseline = git("-C", repo, "rev-parse", "HEAD");
    stage = "dispatch";
    const thread = client.startThread({
      workingDirectory: repo, sandboxMode: "workspace-write", approvalPolicy: "never",
      networkAccessEnabled: false, webSearchMode: "disabled",
    });
    const { events } = await thread.runStreamed(task, { signal: AbortSignal.timeout(120_000) });
    for await (const event of events) {
      activity.push(event.type === "item.completed" ? event.item.type : event.type);
      if (event.type === "turn.completed") usage = event.usage;
      if (event.type === "turn.failed" || event.type === "error") {
        stage = event.type;
        throw new Error();
      }
    }
    stage = "incomplete turn";
    if (!usage) throw new Error();
    stage = "artifact";
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 512) throw new Error();
    const source = readFileSync(file, "utf8");
    if (source === original || !isAllowed(source)) throw new Error();
    // Reconstruct just the accepted file in a clean Git index.
    initialize(root, "artifact");
    writeFileSync(join(root, "percent.mjs"), original);
    git("add", "percent.mjs");
    writeFileSync(join(root, "percent.mjs"), source);
    diff = git("diff", "--", "percent.mjs") + "\n";
    stage = "test";
    check(source);
    stage = "passed";
  } catch {
    // SDK exceptions can include raw stderr. Only report the failing stage.
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return { baseline, task, activity, usage, diff, stage, elapsedMs: Date.now() - start };
}
