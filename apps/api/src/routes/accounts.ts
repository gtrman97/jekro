import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { Request, RequestHandler, Router } from "express";
import { SignJWT } from "jose";
import { withTransaction } from "@jekro/ledger";
import { AccountInputSchema, CreateProjectSchema, ResourceIdSchema } from "@jekro/shared";
import { authenticate } from "../auth.ts";
import { ApiError } from "../middleware/errors.ts";
import { jsonBody } from "../middleware/json.ts";
import { limitPeer } from "../middleware/limits.ts";
import type { WorkflowConfig } from "./workflow.ts";

function passwordHash(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, hash) => error ? reject(error) : resolve(hash));
  });
}

const noStore: RequestHandler = (_request, response, next) => {
  response.set("Cache-Control", "no-store");
  next();
};

export function registerAccountRoutes(routes: Router, { pool, jwtSecret, accountsEnabled, demoEnabled }: WorkflowConfig) {
  async function human(request: Request) {
    const principal = await authenticate(request, pool, jwtSecret, demoEnabled);
    if (principal.kind !== "person" || principal.demoProjectId) throw new ApiError(403, "Human account required");
    return principal.id;
  }

  const access = limitPeer(120);
  if (accountsEnabled) {
    routes.get("/auth", noStore, (_request, response) => response.json({ enabled: true }));
    const attempts = limitPeer(20);
    for (const operation of ["register", "login"]) {
      routes.post("/auth/" + operation, noStore, attempts, ...jsonBody, async (request, response) => {
        const input = AccountInputSchema.safeParse(request.body);
        if (!input.success) throw new ApiError(400, "Invalid username or password format");
        const { username, password } = input.data;
        let id: string;
        if (operation === "register") {
          const salt = randomBytes(16);
          const hash = await passwordHash(password, salt);
          const { rows: [created] } = await pool.query<{ id: string }>(
            `INSERT INTO users(username,password_salt,password_hash) VALUES ($1,$2,$3)
             ON CONFLICT (username) DO NOTHING RETURNING id`, [username, salt, hash],
          );
          if (!created) throw new ApiError(409, "Username unavailable");
          id = created.id;
        } else {
          const { rows: [user] } = await pool.query<{ id: string; password_salt: Buffer; password_hash: Buffer }>(
            "SELECT id, password_salt, password_hash FROM users WHERE username=$1", [username],
          );
          // Perform the expensive derivation even for an unknown username.
          const hash = await passwordHash(password, user?.password_salt ?? randomBytes(16));
          if (!user || !timingSafeEqual(hash, user.password_hash)) throw new ApiError(401, "Invalid credentials");
          id = user.id;
        }
        const expiry = Math.floor(Date.now() / 1000) + 3600;
        const token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" })
          .setSubject(id).setIssuer("jekro").setAudience("jekro-api").setIssuedAt().setExpirationTime(expiry).sign(jwtSecret);
        response.status(operation === "register" ? 201 : 200).json({
          user: { id, username }, token, expiresAt: new Date(expiry * 1000).toISOString(),
        });
      });
    }

    routes.get("/auth/me", noStore, access, async (request, response) => {
      const { rows: [user] } = await pool.query("SELECT id, username FROM users WHERE id=$1", [await human(request)]);
      if (!user) throw new ApiError(401, "Invalid credentials");
      response.json(user);
    });
  }

  routes.get("/projects", noStore, access, async (request, response) => {
    const userId = await human(request);
    const after = ResourceIdSchema.nullable().safeParse(request.query.after ?? null);
    if (!after.success) throw new ApiError(400, "Invalid cursor");
    const { rows } = await pool.query(
      `SELECT p.id, p.name, m.role FROM projects p JOIN project_memberships m ON m.project_id=p.id
       WHERE m.user_id=$1 AND ($2::uuid IS NULL OR p.id>$2)
         AND NOT EXISTS (SELECT FROM demo_workspaces WHERE project_id=p.id)
       ORDER BY p.id LIMIT 100`, [userId, after.data],
    );
    response.json(rows);
  });

  routes.post("/projects", noStore, access, limitPeer(20), ...jsonBody, async (request, response) => {
    const userId = await human(request);
    const input = CreateProjectSchema.safeParse(request.body);
    if (!input.success) throw new ApiError(400, "Invalid project name");
    const project = await withTransaction(pool, async (client) => {
      const { rows: [created] } = await client.query<{ id: string; name: string }>(
        "INSERT INTO projects(name,m1_auto_approve) VALUES ($1,true) RETURNING id,name", [input.data.name],
      );
      if (!created) throw new Error("Project was not inserted");
      await client.query("INSERT INTO project_memberships(project_id,user_id,role) VALUES ($1,$2,'admin')",
        [created.id, userId]);
      return created;
    });
    response.status(201).json(project);
  });
}
