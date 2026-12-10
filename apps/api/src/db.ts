
import { Pool } from "pg";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is required");
}

export const pool = new Pool({
  connectionString,
  max: 10,
  connectionTimeoutMillis: 2_000,
  statement_timeout: 15_000,
  query_timeout: 16_000,
  idle_in_transaction_session_timeout: 15_000,
});
