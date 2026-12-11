ALTER TABLE tickets
ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'
CHECK (priority IN ('low', 'normal', 'high', 'urgent'));

CREATE TABLE ticket_comments (
    action_id UUID PRIMARY KEY REFERENCES actions(id),
    project_id UUID NOT NULL,
    ticket_id UUID NOT NULL,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
    FOREIGN KEY (project_id, ticket_id) REFERENCES tickets(project_id, id)
);
