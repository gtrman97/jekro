CREATE INDEX actions_project_ticket_created_idx
ON actions (project_id, ticket_id, created_at DESC, id DESC);
