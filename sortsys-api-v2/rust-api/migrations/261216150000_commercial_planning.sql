ALTER TABLE commercial_cases
    ADD COLUMN planning JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN planning_revision INTEGER NOT NULL DEFAULT 0;
