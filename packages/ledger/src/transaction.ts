import type { Pool, PoolClient } from "pg";

export async function withTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();

  let discardClient = false;
  try {
    await client.query("BEGIN");

    const result = await operation(client);

    const { command } = await client.query("COMMIT");
    if (command !== "COMMIT") throw new Error("PostgreSQL did not commit the transaction");

    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      discardClient = true;
      throw new AggregateError(
        [error, rollbackError],
        "Transaction failed and rollback also failed",
        { cause: rollbackError },
      );
    }

    throw error;
  } finally {
    client.release(discardClient);
  }
}
