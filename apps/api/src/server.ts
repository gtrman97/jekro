import { randomUUID } from "node:crypto";
import express from "express";
import { demoRoutes } from "./routes/demo.ts";
import { handleError, notFound } from "./middleware/errors.ts";
import { ticketRoutes } from "./routes/tickets.ts";
import { workflowRoutes } from "./routes/workflow.ts";
import type { WorkflowConfig } from "./routes/workflow.ts";

export function createApp(workflow?: WorkflowConfig) {
  const app = express();
  app.disable("x-powered-by");
  app.use((request, response, next) => {
    const started = performance.now();
    const requestId = randomUUID();
    // Never log URLs, headers, request/response bodies or principal objects.
    if (workflow) response.once("finish", () => {
      console.log(JSON.stringify({
        event: "api_request", request_id: requestId, method: request.method,
        status: response.statusCode, duration_ms: Math.round(performance.now() - started),
        action_id: response.locals.actionId,
      }));
    });
    response.set({
      "X-Request-Id": requestId,
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });

  const routes = express.Router();
  routes.get(["/health", "/healthz"], (_request, response) => {
    response.set("Cache-Control", "no-store").json({ status: "ok" });
  });
  routes.get("/readyz", async (_request, response) => {
    response.set("Cache-Control", "no-store");
    try {
      if (!workflow) throw new Error("No database configured");
      await workflow.pool.query("SELECT 1");
      response.json({ status: "ready" });
    } catch {
      response.status(503).json({ status: "unavailable" });
    }
  });
  routes.use(ticketRoutes);
  if (workflow) {
    routes.use(workflowRoutes(workflow));
    if (workflow.demoEnabled) routes.use(demoRoutes(workflow));
  }

  app.use(routes);
  app.use(notFound);
  app.use(handleError);
  return app;
}
