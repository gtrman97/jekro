import { readFileSync } from "node:fs";
import { Codex } from "@openai/codex-sdk";
import { run } from "./spike.ts";

if (process.argv[2] !== "--live" || !import.meta.url.startsWith("file:///runner/")) {
  throw new Error("Use the disposable Docker runner with --live");
}
const apiKey = readFileSync(0, "utf8").trim();
if (!apiKey) throw new Error("Missing key on stdin");
const client = new Codex({
  apiKey,
  env: { HOME: "/home/node", PATH: "/usr/local/bin:/usr/bin:/bin" },
  config: {
    sandbox_workspace_write: { exclude_slash_tmp: true, exclude_tmpdir_env_var: true },
    shell_environment_policy: { inherit: "none", set: { PATH: "/usr/local/bin:/usr/bin:/bin" } },
  },
});
const report = await run(client);
console.log(JSON.stringify(report, null, 2));
if (report.stage !== "passed") process.exitCode = 1;
