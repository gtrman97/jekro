-- People are provisioned by their trusted JWT subject for the demo.
CREATE TABLE project_memberships (
    project_id UUID NOT NULL REFERENCES projects(id),
    user_id UUID NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'manager', 'developer', 'submitter')),
    PRIMARY KEY (project_id, user_id)
);

CREATE TABLE agent_keys (
    key_hash TEXT PRIMARY KEY CHECK (key_hash ~ '^[0-9a-f]{64}$'),
    project_id UUID NOT NULL,
    agent_id UUID NOT NULL,
    revoked_at TIMESTAMPTZ,
    FOREIGN KEY (project_id, agent_id) REFERENCES agents(project_id, id)
);

CREATE INDEX actions_project_ticket_idx ON actions (project_id, ticket_id);
