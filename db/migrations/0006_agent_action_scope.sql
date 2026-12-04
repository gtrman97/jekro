-- Existing agents have no recorded grants. Require explicit authorization.
ALTER TABLE agents
ADD COLUMN allowed_action_types TEXT[] NOT NULL DEFAULT '{}';
