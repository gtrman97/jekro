-- Keep existing trusted JWT subjects and demo identities intact.
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username TEXT UNIQUE NOT NULL CHECK (username ~ '^[a-z0-9_-]{3,40}$'),
    password_salt BYTEA NOT NULL CHECK (octet_length(password_salt)=16),
    password_hash BYTEA NOT NULL CHECK (octet_length(password_hash)=64)
);
CREATE INDEX memberships_for_user ON project_memberships(user_id, project_id);
