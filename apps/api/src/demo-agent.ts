import type { Pool, PoolClient } from "pg";

export const demoAgentName = "Scripted status agent";

export async function findDemoAgent(db: Pool | PoolClient, projectId: string, lock = false) {
  const { rows } = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM agents WHERE project_id = $1 AND name = $2
       AND is_active AND 'set_status' = ANY(allowed_action_types)
       ORDER BY id LIMIT 2 ${lock ? "FOR SHARE" : ""}`,
    [projectId, demoAgentName],
  );
  return rows.length === 1 ? rows[0] : undefined;
}
