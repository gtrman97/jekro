-- Do not expand the authority of existing grants or demo workspaces.
ALTER TABLE projects ADD COLUMN m1_auto_approve BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE tickets
    ADD COLUMN assigned_user_id UUID,
    ADD COLUMN assigned_agent_id UUID,
    ADD COLUMN parent_id UUID,
    ADD CHECK (num_nonnulls(assigned_user_id, assigned_agent_id) <= 1),
    ADD CHECK (parent_id <> id),
    ADD FOREIGN KEY (project_id, assigned_user_id) REFERENCES project_memberships(project_id, user_id),
    ADD FOREIGN KEY (project_id, assigned_agent_id) REFERENCES agents(project_id, id),
    ADD FOREIGN KEY (project_id, parent_id) REFERENCES tickets(project_id, id);

-- Use the same check for human writes, proposals and worker execution.
-- Keep a concurrent revocation from slipping between validation and mutation.
CREATE FUNCTION lock_ticket_assignee(p_project uuid, p_kind text, p_id uuid, p_actions text[])
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
    IF p_kind = 'user' THEN
        PERFORM 1 FROM project_memberships WHERE project_id=p_project AND user_id=p_id FOR SHARE;
    ELSIF p_kind = 'agent' THEN
        PERFORM 1 FROM agents WHERE project_id=p_project AND id=p_id
            AND is_active AND allowed_action_types && p_actions FOR SHARE;
    ELSE
        RETURN false;
    END IF;
    RETURN FOUND;
END;
$$;
