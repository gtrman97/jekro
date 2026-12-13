import { CodingResultSchema, CodingTaskSchema } from "@jekro/shared";
import type { CodingTask } from "@jekro/shared";
import type { Pool } from "pg";

export interface CodingProvider {
  readonly id: "simulated";
  run(task: Readonly<CodingTask>): Promise<unknown>;
}

export const simulation: CodingProvider = {
  id: "simulated",
  async run(task) {
    // A proposed fixture only. JSON encoding keeps ticket lines inside string literals.
    const fixture = JSON.stringify({
      ticket: task.ticketId,
      version: task.baseVersion,
      title: task.title,
      descriptionPreview: task.description.slice(0, 160),
      acceptancePreview: task.acceptanceCriteria.slice(0, 160),
    }, null, 2).split("\n");
    return {
      simulated: true,
      summary: `Proposed a sample regression fixture for “${task.title}” with requirements from version ${task.baseVersion}.`,
      diff: ["--- /dev/null", "+++ b/fixtures/requirements.json", `@@ -0,0 +1,${fixture.length} @@`,
        ...fixture.map((line) => "+" + line)].join("\n"),
      validation: "Simulated pass · No repository tests were run.",
    };
  },
};

interface Claim {
  id: string;
  task: unknown;
  token: string;
  expired: boolean;
  exhausted: boolean;
}

const sessionEnded = `EXISTS (SELECT FROM demo_workspaces d WHERE d.project_id = c.project_id
  AND (d.revoked_at IS NOT NULL OR d.expires_at <= clock_timestamp()))`;

export async function runCoding(pool: Pool, provider: CodingProvider = simulation) {
  const { rows: [claim] } = await pool.query<Claim>(`
    WITH candidate AS (
      SELECT id, attempts = 3 AS exhausted, ${sessionEnded} AS expired
      FROM coding_executions c
      WHERE provider = $1 AND (state = 'queued' OR
        (state = 'running' AND lease_expires_at <= statement_timestamp()))
      ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE coding_executions c SET state = 'running', attempts = least(3, attempts + 1),
      started_at = coalesce(started_at, clock_timestamp()), lease_token = gen_random_uuid(),
      lease_expires_at = clock_timestamp() + interval '60 seconds'
    FROM candidate WHERE c.id = candidate.id
    RETURNING c.id, c.task, lease_token AS token, candidate.expired, candidate.exhausted
  `, [provider.id]);
  if (!claim) return false;

  let result = null;
  let failure = claim.expired ? "session_ended" : claim.exhausted ? "interrupted" : null;
  if (!failure) {
    try {
      result = CodingResultSchema.parse(await provider.run(CodingTaskSchema.parse(claim.task)));
    } catch {
      failure = "simulation_failed";
    }
  }

  // A lost lease discards the entire result. Never store raw errors or event streams.
  const completed = await pool.query(`
    WITH owned AS (
      SELECT id, CASE WHEN ${sessionEnded} THEN 'session_ended' ELSE $3::text END AS reason
      FROM coding_executions c WHERE id=$1 AND state='running' AND lease_token=$2 FOR UPDATE
    )
    UPDATE coding_executions c SET finished_at=clock_timestamp(), lease_token=NULL, lease_expires_at=NULL,
      state=CASE WHEN reason IS NULL THEN 'succeeded' ELSE 'failed' END,
      failure=reason, result=CASE WHEN reason IS NULL THEN $4::jsonb END
    FROM owned WHERE c.id=owned.id AND c.lease_expires_at > clock_timestamp()
  `, [claim.id, claim.token, failure, result]);
  return completed.rowCount === 1;
}
