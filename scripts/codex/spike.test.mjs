import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { Codex } from "@openai/codex-sdk";
import { check, run } from "./spike.ts";

test("independent checks reject the baseline and unexpected code", () => {
  assert.throws(() => check("export function percent(x) { return Math.min(100, x); }\n"));
  assert.throws(() => check("export function percent(x) { return process.exit(0); }\n"), /unexpected/);
});

function useLegacyGit(t, failInit = false) {
  const dir = mkdtempSync(join(tmpdir(), "legacy-git-"));
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "git"), `#!/bin/sh
PATH=\${PATH#*:}
if [ "$1" = "-C" ]; then cd "$2" || exit 1; shift 2; fi
case "$1" in
  init)
    ${failInit ? "echo private-detail >&2; exit 1" : ""}
    for arg in "$@"; do
      case "$arg" in -b*|--initial-branch*) exit 129 ;; esac
    done
    exec git -c init.defaultBranch=legacy "$@" ;;
  add)
    [ "$(git symbolic-ref HEAD)" = refs/heads/main ] || exit 1 ;;
esac
exec git "$@"
`, { mode: 0o700 });
  process.env.PATH = dir + delimiter + path;
}

test("fixture initialization reports the failed operation without Git stderr", async (t) => {
  useLegacyGit(t, true);
  const report = await run(new Codex({ codexPathOverride: "/dev/null" }));
  assert.equal(report.stage, "fixture: git init");
  assert.doesNotMatch(JSON.stringify(report), /private-detail/);
});

for (const mode of ["fix", "wrong", "unchanged", "failure"]) {
  test(`SDK with offline CLI: ${mode}`, async (t) => {
    if (mode === "fix") useLegacyGit(t);
    const dir = mkdtempSync(join(tmpdir(), "fake-cli-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const cli = join(dir, "cli.mjs");
    writeFileSync(cli, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const args = process.argv;
assert.match(readFileSync(0, "utf8"), /clamp/);
assert.equal(args[args.indexOf("--sandbox")+1], "workspace-write");
assert.ok(args.includes("sandbox_workspace_write.network_access=false"));
assert.ok(args.includes('approval_policy="never"'));
const file = args[args.indexOf("--cd")+1] + "/percent.mjs";
const mode = process.env.MODE;
if (mode === "failure") {
  console.log(JSON.stringify({type:"turn.failed",error:{message:"private-detail"}}));
} else {
  if (mode !== "unchanged") {
    const expr = mode === "fix" ? "Math.max(0, Math.min(100, x))" : "x";
    writeFileSync(file, "export function percent(x) { return " + expr + "; }\\n");
  }
  console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"private-detail"}}));
  console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:42}}));
}
`, { mode: 0o700 });
    const report = await run(new Codex({
      codexPathOverride: cli, env: { PATH: process.env.PATH, MODE: mode },
    }));
    assert.doesNotMatch(JSON.stringify(report), /private-detail/);
    assert.equal(report.baseline, "4d25f55d50fc84f9e6ba84962e23f32d2ca21b2c");
    assert.equal(report.stage, {
      fix: "passed", wrong: "test", unchanged: "artifact", failure: "turn.failed",
    }[mode]);
    if (mode === "fix") {
      assert.match(report.diff, /\+export function percent.*Math.max/);
      assert.equal(report.usage.input_tokens, 42);
      assert.ok(report.activity.includes("agent_message"));
    }
  });
}
