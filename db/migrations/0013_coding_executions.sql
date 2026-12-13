CREATE TABLE coding_executions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL,
    ticket_id UUID NOT NULL,
    requested_by UUID NOT NULL,
    request_id UUID NOT NULL,
    source_version INTEGER NOT NULL CHECK (source_version > 0),
    task JSONB NOT NULL CHECK (octet_length(task::text) <= 80000),
    provider TEXT NOT NULL DEFAULT 'simulated' CHECK (provider = 'simulated'),
    state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    lease_token UUID,
    lease_expires_at TIMESTAMPTZ,
    result JSONB CHECK (octet_length(result::text) <= 32768),
    failure TEXT CHECK (failure IN ('simulation_failed','interrupted','session_ended')),
    FOREIGN KEY (project_id, ticket_id) REFERENCES tickets(project_id, id) ON DELETE CASCADE,
    UNIQUE (project_id, requested_by, request_id),
    CHECK ((state = 'running') = (lease_token IS NOT NULL)),
    CHECK ((state = 'running') = (lease_expires_at IS NOT NULL)),
    CHECK ((state IN ('succeeded','failed')) = (finished_at IS NOT NULL)),
    CHECK ((state = 'succeeded') = (result IS NOT NULL)),
    CHECK ((state = 'failed') = (failure IS NOT NULL))
);

CREATE UNIQUE INDEX coding_one_active ON coding_executions(project_id)
    WHERE state IN ('queued','running');
CREATE INDEX coding_history ON coding_executions(project_id, ticket_id, created_at DESC, id DESC);
CREATE INDEX coding_queue ON coding_executions(created_at, id) WHERE state IN ('queued','running');
