import { randomUUID } from "node:crypto";
import { Router } from "express";
import type { RequestHandler } from "express";
import { SignJWT } from "jose";
import type { TicketStatus } from "@jekro/shared";
import { authenticate } from "../auth.ts";
import { ApiError } from "../middleware/errors.ts";
import { demoConfig } from "../demo-config.ts";
import { demoAgentName } from "../demo-agent.ts";
import type { WorkflowConfig } from "./workflow.ts";

const demoTickets: ReadonlyArray<readonly [string, TicketStatus, string, string]> = [
  ["Add a retry budget to webhook delivery", "open", "Bound delivery attempts when downstream services time out.", "Stop after five attempts. Record the final failure."],
  ["Document the database restore runbook", "open", "Walk through restoring a nightly backup into an empty cluster.", "Verify row counts and run a read-only smoke query."],
  ["Expose queue depth on the health dashboard", "open", "Show waiting jobs separately from running jobs.", "Refresh each minute and show zero for an empty queue."],
  ["Instrument background job latency", "in_progress", "Measure time between enqueue and claim.", "Report p50 and p95 without job IDs."],
  ["Validate request IDs at the API boundary", "in_progress", "Prevent malformed correlation IDs from reaching logs.", "Replace invalid IDs and echo the replacement in the response."],
  ["Review the PostgreSQL connection pool settings", "in_review", "Check pool capacity under concurrent worker load.", "Reserve ten connections for maintenance."],
  ["Add a smoke test for deployment rollbacks", "in_review", "Exercise rollback in staging after a failed release.", "Verify the previous build serves the readiness endpoint."],
  ["Standardize error responses across the API", "done", "Align validation failures across project routes.", "Return a consistent JSON error without stack traces."],
];

export function demoRoutes({ pool, jwtSecret }: WorkflowConfig) {
  const routes = Router();
  const limits = demoConfig();

  routes.get("/demo", (_request, response) => {
    response.set("Cache-Control", "no-store").json({ enabled: true });
  });

  const provision = (resetting: boolean): RequestHandler => async (request, response) => {
    // A non-simple request prevents cross-site form submissions. The API has no CORS grants.
    if (!request.is("application/json")) throw new ApiError(415, "JSON required");
    const principal = resetting ? await authenticate(request, pool, jwtSecret, true) : undefined;
    if (principal && (principal.kind !== "person" || !principal.demoProjectId)) {
      throw new ApiError(403, "Demo access required");
    }

    const client = await pool.connect();
    let discardClient = false;
    let reclaimed = 0;
    try {
      await client.query("BEGIN");
      // Shared across API processes so simultaneous visitors cannot overshoot provisioning limits.
      await client.query("SELECT pg_advisory_xact_lock(1487132942, 1)");
      const { rows: [usage] } = await client.query<{ recent: number }>(
        `SELECT count(*)::int AS recent FROM demo_workspaces
         WHERE created_at > statement_timestamp() - interval '1 minute'`,
      );
      if (usage && usage.recent >= limits.recent) {
        response.set("Retry-After", "60");
        throw new ApiError(429, "Demo is busy. Try again in a minute.");
      }

      // Retain any workspace with ledger history or operator-provisioned credentials.
      const { rows: retired } = await client.query<{ project_id: string }>(
        `SELECT p.id AS project_id FROM demo_workspaces d JOIN projects p ON p.id = d.project_id
         WHERE least(d.expires_at, d.revoked_at) <= statement_timestamp() - make_interval(mins => $1)
           AND d.created_at <= statement_timestamp() - interval '1 minute'
           AND NOT EXISTS (SELECT FROM tickets WHERE project_id = p.id AND deleted_at IS NOT NULL)
           AND NOT EXISTS (SELECT FROM actions WHERE project_id = p.id)
           AND NOT EXISTS (SELECT FROM agent_keys WHERE project_id = p.id)
         ORDER BY least(d.expires_at, d.revoked_at), p.id
         LIMIT 50
         FOR UPDATE OF d, p SKIP LOCKED`,
        [limits.grace],
      );
      // Recheck in a fresh snapshot under both locks. A writer may have
      // committed after the candidate statement took its snapshot.
      const candidates = retired.map(({ project_id }) => project_id);
      const retiredIds = candidates.length ? (await client.query<{ id: string }>(
        `SELECT id FROM projects p WHERE id = ANY($1::uuid[])
           AND NOT EXISTS (SELECT FROM tickets WHERE project_id = p.id AND deleted_at IS NOT NULL)
           AND NOT EXISTS (SELECT FROM actions WHERE project_id = p.id)
           AND NOT EXISTS (SELECT FROM agent_keys WHERE project_id = p.id)`,
        [candidates],
      )).rows.map(({ id }) => id) : [];
      if (retiredIds.length) {
        for (const table of ["project_memberships", "tickets", "agents", "demo_workspaces"]) {
          await client.query(`DELETE FROM ${table} WHERE project_id = ANY($1::uuid[])`, [retiredIds]);
        }
        await client.query("DELETE FROM projects WHERE id = ANY($1::uuid[])", [retiredIds]);
        reclaimed = retiredIds.length;
      }

      const { rows: [capacity] } = await client.query<{ total: number; active: number }>(
        `SELECT count(*)::int AS total, count(*) FILTER (
           WHERE expires_at > statement_timestamp() AND revoked_at IS NULL
         )::int AS active FROM demo_workspaces`,
      );
      if (capacity && (capacity.total >= limits.retained || (!resetting && capacity.active >= limits.active))) {
        // Preserve any completed cleanup even when admission remains closed.
        await client.query("COMMIT");
        if (reclaimed) console.log(JSON.stringify({ event: "demo_workspaces_reclaimed", count: reclaimed }));
        response.set("Retry-After", "60").status(503).json({ error: "Demo capacity reached. Try again later." });
        return;
      }

      if (principal?.kind === "person") {
        const oldScope = [principal.demoProjectId, principal.id];
        const revoked = await client.query(
          `UPDATE demo_workspaces SET revoked_at = statement_timestamp()
           WHERE project_id = $1 AND reviewer_id = $2 AND revoked_at IS NULL
             AND expires_at > statement_timestamp()`,
          oldScope,
        );
        if (!revoked.rowCount) throw new ApiError(401, "Demo session expired");
        await client.query("DELETE FROM project_memberships WHERE project_id = $1 AND user_id = $2", oldScope);
        await client.query("UPDATE agents SET is_active = false WHERE project_id = $1", [principal.demoProjectId]);
      }

      const projectId = randomUUID();
      const reviewerId = randomUUID();
      await client.query("INSERT INTO projects (id, name) VALUES ($1, 'Platform Engineering')", [projectId]);
      await client.query(
        "INSERT INTO project_memberships (project_id, user_id, role) VALUES ($1, $2, 'manager')",
        [projectId, reviewerId],
      );
      await client.query(
        `INSERT INTO tickets (project_id, title, status, description, acceptance_criteria)
         SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[])`,
        [projectId, demoTickets.map(([title]) => title), demoTickets.map(([, status]) => status),
          demoTickets.map((row) => row[2]), demoTickets.map((row) => row[3])],
      );
      await client.query(
        `INSERT INTO agents (project_id, name, allowed_action_types)
         VALUES ($1, $2, ARRAY['set_status', 'set_priority', 'add_comment'])`, [projectId, demoAgentName],
      );
      const { rows: [workspace] } = await client.query<{ expiration: number }>(
        `INSERT INTO demo_workspaces (project_id, reviewer_id, expires_at)
         VALUES ($1, $2, date_trunc('second', statement_timestamp()) + make_interval(mins => $3))
         RETURNING extract(epoch FROM expires_at)::int AS expiration`,
        [projectId, reviewerId, limits.lifetime],
      );
      if (!workspace) throw new Error("No demo workspace returned");
      const token = await new SignJWT({ demoProjectId: projectId })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer("jekro").setAudience("jekro-api").setSubject(reviewerId)
        .setIssuedAt().setExpirationTime(workspace.expiration).sign(jwtSecret);
      await client.query("COMMIT");
      if (reclaimed) console.log(JSON.stringify({ event: "demo_workspaces_reclaimed", count: reclaimed }));

      response.set("Cache-Control", "no-store").status(201).json({
        token, projectId, expiresAt: new Date(workspace.expiration * 1000).toISOString(),
      });
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discardClient = true;
      }
      throw error;
    } finally {
      // A failed rollback must discard the client instead of returning it to the pool.
      client.release(discardClient);
    }
  };

  routes.post("/demo/session", provision(false));
  routes.post("/demo/reset", provision(true));
  return routes;
}
