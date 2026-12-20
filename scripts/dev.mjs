import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const env = { ...process.env };
const children = new Map();
const shutdown = new AbortController();
const { signal } = shutdown;
let failure;
let force;

function stop(reason) {
  if (signal.aborted) return;
  failure = reason;
  shutdown.abort();
  for (const child of children.keys()) child.kill("SIGTERM");
  force = setTimeout(() => {
    for (const child of children.keys()) child.kill("SIGKILL");
  }, 65_000);
}

for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => stop());

function start(label, command, args, service = false) {
  signal.throwIfAborted();
  const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  for (const [stream, output] of [[child.stdout, console.log], [child.stderr, console.error]]) {
    createInterface({ input: stream }).on("line", (line) => output(`[${label}] ${line}`));
  }
  const finished = new Promise((resolve) => {
    child.once("error", (error) => {
      const reason = new Error(`${label}: ${error.message}`);
      stop(reason);
      resolve(reason);
    });
    child.once("close", (code, termination) => {
      const reason = code === 0 && !service ? undefined :
        new Error(`${label} exited (${termination ?? code})`);
      if (reason) stop(reason);
      resolve(reason);
    });
  });
  children.set(child, finished);
  void finished.then(() => children.delete(child));
  return finished;
}

async function step(label, command, args) {
  const error = await start(label, command, args);
  if (error) throw error;
}

function port(name, fallback) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`Invalid ${name}`);
  return value;
}

async function checkPort(name, portNumber) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", (error) => reject(new Error(
      `${name} cannot bind 127.0.0.1:${portNumber} (${error.code}). Free the port or change it.`,
    )));
    server.listen(portNumber, "127.0.0.1", () => server.close(resolve));
  });
}

async function ready(label, url) {
  for (let attempt = 0; attempt < 60; attempt++) {
    signal.throwIfAborted();
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
    }).catch(() => null);
    if (response?.ok) {
      await response.body?.cancel();
      return;
    }
    await response?.body?.cancel();
    await delay(500, undefined, { signal });
  }
  throw new Error(`${label} did not become ready at ${url}`);
}

try {
  const apiPort = port("PORT", 3000);
  const webPort = port("JEKRO_WEB_PORT", 5173);
  if (apiPort === webPort) throw new Error("PORT and JEKRO_WEB_PORT must differ");
  await Promise.all([checkPort("API", apiPort), checkPort("Web", webPort)]);

  if (env.JEKRO_JWT_SECRET === undefined) {
    const secretFile = ".env.dev-secret";
    await writeFile(secretFile, randomBytes(32).toString("hex"), { mode: 0o600, flag: "wx" })
      .catch((error) => { if (error.code !== "EEXIST") throw error; });
    env.JEKRO_JWT_SECRET = await readFile(secretFile, "utf8");
  }
  if (Buffer.byteLength(env.JEKRO_JWT_SECRET) < 32) throw new Error("JEKRO_JWT_SECRET requires at least 32 bytes");
  env.JEKRO_DEMO_ENABLED ??= "true";
  env.JEKRO_ACCOUNTS_ENABLED ??= "true";
  env.HOST = "127.0.0.1";
  env.PORT = String(apiPort);
  env.JEKRO_API_TARGET = `http://127.0.0.1:${apiPort}`;
  if (!env.DATABASE_URL) {
    await step("postgres", "docker", ["compose", "up", "-d", "--wait", "--wait-timeout", "60", "postgres"]);
    env.DATABASE_URL = "postgresql://jekro:jekro_dev_password@127.0.0.1:5435/jekro";
  }
  const node = process.execPath;
  const tsc = "node_modules/typescript/bin/tsc";
  await step("shared", node, [tsc, "-p", "packages/shared/tsconfig.json"]);
  await step("ledger", node, [tsc, "-p", "packages/ledger/tsconfig.json"]);
  await step("migrations", node, ["apps/api/scripts/migrate.mjs"]);
  void start("api", node, ["apps/api/src/index.ts"], true);
  await ready("API", `${env.JEKRO_API_TARGET}/readyz`);
  void start("worker", node, ["apps/worker/src/index.ts"], true);
  const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
  const vite = join(dirname(webRequire.resolve("vite/package.json")), "bin/vite.js");
  void start("web", node, [vite, "apps/web",
    "--host", "127.0.0.1", "--port", String(webPort), "--strictPort"], true);
  const webUrl = `http://127.0.0.1:${webPort}`;
  await ready("Web", `${webUrl}/api/readyz`);
  console.log(`[dev] Open ${webUrl}`);
  await Promise.all(children.values());
} catch (error) {
  stop(error);
} finally {
  await Promise.all(children.values());
  clearTimeout(force);
  if (failure) {
    console.error(`[dev] ${failure.message}`);
    process.exitCode = 1;
  }
}
