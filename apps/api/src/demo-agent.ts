import type { Pool, PoolClient } from "pg";

export const demoAgentName = "Scripted status agent";

export async function findDemoAgent(db: Pool | PoolClient, projectId: string, lock = false, actionType = "set_status") {
  const { rows } = await db.query<{ id: string; name: string; allowedActions: string[] }>(
    `SELECT id, name, allowed_action_types AS "allowedActions" FROM agents WHERE project_id = $1 AND name = $2
       AND is_active AND $3 = ANY(allowed_action_types)
       ORDER BY id LIMIT 2 ${lock ? "FOR SHARE" : ""}`,
    [projectId, demoAgentName, actionType],
  );
  return rows.length === 1 ? rows[0] : undefined;
}
