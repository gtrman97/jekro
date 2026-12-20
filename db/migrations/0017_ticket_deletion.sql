-- Keep the human decision on the retained ticket, independent of agent events.
ALTER TABLE tickets
    ADD COLUMN deleted_at timestamptz,
    ADD COLUMN deleted_by uuid,
    ADD COLUMN deleted_assignee jsonb,
    ADD CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND deleted_assignee IS NULL)
        OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL
            AND assigned_user_id IS NULL AND assigned_agent_id IS NULL));

CREATE INDEX active_ticket_children ON tickets(project_id, parent_id)
    WHERE deleted_at IS NULL AND parent_id IS NOT NULL;

CREATE FUNCTION preserve_deleted_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Deleted tickets are immutable';
END;
$$;

CREATE TRIGGER preserve_deleted_ticket
BEFORE UPDATE OR DELETE ON tickets
FOR EACH ROW WHEN (OLD.deleted_at IS NOT NULL)
EXECUTE FUNCTION preserve_deleted_ticket();
