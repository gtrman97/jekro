import type { RequestHandler, Router } from "express";
import type { Pool } from "pg";
import { withTransaction } from "@jekro/ledger";
import { MemberSchema, ResourceIdSchema, RoleChangeSchema } from "@jekro/shared";
import { canApprove, projectRole } from "../auth.ts";
import { ApiError } from "../middleware/errors.ts";
import { jsonBody } from "../middleware/json.ts";

const denied = () => new ApiError(403, "Project access denied");

export function registerMemberRoutes(project: Router, pool: Pool) {
  project.get("/members", async (request, response) => {
    const { projectId, principal } = response.locals.workflow;
    if (principal.kind !== "person") throw denied();
    const after = ResourceIdSchema.nullable().safeParse(request.query.after ?? null);
    if (!after.success) throw new ApiError(400, "Invalid cursor");
    const { rows } = await pool.query(
      `SELECT m.user_id AS "userId", m.role, u.username
       FROM project_memberships m LEFT JOIN users u ON u.id=m.user_id
       WHERE m.project_id=$1 AND ($2::uuid IS NULL OR m.user_id>$2)
         AND EXISTS (SELECT FROM project_memberships WHERE project_id=$1 AND user_id=$3)
       ORDER BY m.user_id LIMIT 100`, [projectId, after.data, principal.id],
    );
    response.json(rows);
  });

  const change = (operation: "add" | "edit" | "remove"): RequestHandler => async (request, response) => {
    const { projectId, principal, mayApprove } = response.locals.workflow;
    if (principal.kind !== "person" || principal.demoProjectId || !mayApprove) throw denied();
    const member = await withTransaction(pool, async (client) => {
      // Serialize roster changes within one project before locking either membership.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1))", [projectId]);
      const role = await projectRole(client, projectId, principal.id, true);
      if (!canApprove(role)) throw denied();
      const add = operation === "add" ? MemberSchema.safeParse(request.body) : undefined;
      const edit = operation === "edit" ? RoleChangeSchema.safeParse(request.body) : undefined;
      const id = ResourceIdSchema.safeParse(add?.data?.userId ?? request.params.userId);
      if (!id.success || add?.success === false || edit?.success === false) throw new ApiError(400, "Invalid member");
      const userId = id.data;
      const next = add?.data?.role ?? edit?.data?.role;
      const { rows: [existing] } = await client.query<{ role: string }>(
        "SELECT role FROM project_memberships WHERE project_id=$1 AND user_id=$2 FOR UPDATE", [projectId, userId],
      );
      const current = existing?.role;
      // No self-removal/demotion, so a project cannot lose its last Admin.
      if (userId === principal.id || (role !== "admin" && (next === "admin" || current === "admin"))) throw denied();
      if (operation === "add") {
        if (current) throw new ApiError(409, "Already a member");
        const inserted = await client.query(
          `INSERT INTO project_memberships(project_id,user_id,role)
           SELECT $1,id,$3 FROM users WHERE id=$2`, [projectId, userId, next],
        );
        if (!inserted.rowCount) throw new ApiError(404, "User not found");
      } else {
        if (!current) throw new ApiError(404, "Member not found");
        if (operation === "remove") {
          const assignments = await client.query(
            "SELECT FROM tickets WHERE project_id=$1 AND assigned_user_id=$2 LIMIT 1", [projectId, userId],
          );
          if (assignments.rowCount) throw new ApiError(409, "Reassign this member's tickets first");
          await client.query("DELETE FROM project_memberships WHERE project_id=$1 AND user_id=$2", [projectId, userId]);
        } else {
          await client.query("UPDATE project_memberships SET role=$3 WHERE project_id=$1 AND user_id=$2",
            [projectId, userId, next]);
        }
      }
      return { userId, role: next };
    });
    if (operation === "remove") response.sendStatus(204);
    else response.status(operation === "add" ? 201 : 200).json(member);
  };
  project.post("/members", ...jsonBody, change("add"));
  project.patch("/members/:userId", ...jsonBody, change("edit"));
  project.delete("/members/:userId", change("remove"));
}
