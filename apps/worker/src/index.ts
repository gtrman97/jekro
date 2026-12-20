import { reportMetrics } from "./metrics.ts";
import { runCoding } from "./coding.ts";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";

import { sweepExpiredProposals } from "@jekro/ledger";
import pg from "pg";

import { createWorkerLedger, runJob } from "./run-job.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");

const pool = new pg.Pool({
  connectionString,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 55_000,
  idle_in_transaction_session_timeout: 55_000,
});
const workerId = randomUUID();
const log = (event: string) => console.log(JSON.stringify({ event, worker_id: workerId }));
pool.on("error", () => log("worker_database_connection_lost"));
const ledger = createWorkerLedger(pool);
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());

let reporting = false;
let nextExpirySweep = 0;
let nextHeartbeat = 0;
const heartbeatFile = process.env.JEKRO_WORKER_HEARTBEAT_FILE;
log("worker_started");
try {
  while (!shutdown.signal.aborted) {
    try {
      if (Date.now() >= nextExpirySweep) {
        await sweepExpiredProposals(pool);
        nextExpirySweep = Date.now() + 60_000;
      }
      const processed = await runJob(pool, ledger, workerId);
      const coded = await runCoding(pool);
      if (Date.now() >= nextHeartbeat) {
        if (heartbeatFile) await writeFile(heartbeatFile, workerId, { mode: 0o600 });
        log("worker_heartbeat");
        if (process.env.JEKRO_TELEMETRY === "true" && !reporting) {
          reporting = true;
          void reportMetrics(pool).catch(() => log("metrics_failed")).finally(() => { reporting = false; });
        }
        nextHeartbeat = Date.now() + 15_000;
      }
      if (processed || coded) continue;
    } catch {
      log("worker_poll_failed");
    }
    await setTimeout(1_000, undefined, { signal: shutdown.signal });
  }
} catch (error) {
  if (!shutdown.signal.aborted || !(error instanceof Error) || error.name !== "AbortError") {
    throw error;
  }
} finally {
  log("worker_stopping");
  await pool.end();
  log("worker_stopped");
}
