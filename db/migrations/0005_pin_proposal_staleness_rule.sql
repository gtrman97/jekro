-- Existing proposals did not record their original rule. Leave it unknown
-- so approval and execution require a new proposal instead of guessing.
ALTER TABLE actions
ADD COLUMN staleness_rule TEXT CHECK (staleness_rule IN ('strict', 'none'));
