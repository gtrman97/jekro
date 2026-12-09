import express from "express";
import { demoRoutes } from "./routes/demo.ts";
import { handleError, notFound } from "./middleware/errors.ts";
import { ticketRoutes } from "./routes/tickets.ts";
import { workflowRoutes } from "./routes/workflow.ts";
import type { WorkflowConfig } from "./routes/workflow.ts";

export function createApp(workflow?: WorkflowConfig) {
  const app = express();
  app.disable("x-powered-by");

  const routes = express.Router();
  routes.get("/health", (_request, response) => {
    response.json({ status: "ok" });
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
