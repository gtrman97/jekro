CREATE INDEX demo_workspaces_created_at_idx ON demo_workspaces (created_at);
CREATE INDEX demo_workspaces_inactive_at_idx ON demo_workspaces (least(expires_at, revoked_at), project_id);
