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
pool.on("error", () => console.error(JSON.stringify({ event: "worker_database_connection_lost" })));
const ledger = createWorkerLedger(pool);
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());

let nextExpirySweep = 0;
try {
  while (!shutdown.signal.aborted) {
    try {
      if (Date.now() >= nextExpirySweep) {
        await sweepExpiredProposals(pool);
        nextExpirySweep = Date.now() + 60_000;
      }
      if (await runJob(pool, ledger)) continue;
    } catch {
      console.error(JSON.stringify({ event: "worker_poll_failed" }));
    }
    await setTimeout(1_000, undefined, { signal: shutdown.signal });
  }
} catch (error) {
  if (!shutdown.signal.aborted || !(error instanceof Error) || error.name !== "AbortError") {
    throw error;
  }
} finally {
  await pool.end();
}
