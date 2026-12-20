-- Optional, server-generated correlation only. Never an authorization input.
ALTER TABLE actions ADD COLUMN trace_parent text
    CHECK (trace_parent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-01$');
