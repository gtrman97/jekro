import { createApp } from "./server.ts";
import { pool } from "./db.ts";

const jwtSecret = Buffer.from(process.env.JEKRO_JWT_SECRET ?? "", "utf8");
const demoEnabled = process.env.JEKRO_DEMO_ENABLED === "true";
if ((demoEnabled || process.env.NODE_ENV === "production") && jwtSecret.length < 32) {
  throw new Error("JEKRO_JWT_SECRET requires at least 32 bytes");
}
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
const host = process.env.HOST ?? "127.0.0.1";
pool.on("error", () => console.error(JSON.stringify({ event: "api_database_connection_lost" })));
const server = createApp({ pool, jwtSecret, demoEnabled, accountsEnabled: process.env.JEKRO_ACCOUNTS_ENABLED === "true" }).listen(port, host, () => {
  console.log(JSON.stringify({ event: "api_listening", port }));
});
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  const timeout = setTimeout(() => server.closeAllConnections(), 15_000);
  server.close(() => {
    clearTimeout(timeout);
    void pool.end();
  });
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
