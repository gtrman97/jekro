-- Legacy keys have only a digest. Never try to recover their prefix.
ALTER TABLE agent_keys
    ADD COLUMN id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    ADD COLUMN prefix TEXT CHECK (prefix ~ '^jekro_[A-Za-z0-9_-]{8}$');

CREATE INDEX agent_keys_by_agent ON agent_keys(project_id, agent_id, id);
