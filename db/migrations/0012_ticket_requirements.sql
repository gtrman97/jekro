ALTER TABLE tickets
    ADD COLUMN description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 8000),
    ADD COLUMN acceptance_criteria TEXT NOT NULL DEFAULT '' CHECK (char_length(acceptance_criteria) <= 4000);
