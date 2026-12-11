ALTER TABLE commercial_documents
    ADD COLUMN IF NOT EXISTS independent_scope BOOLEAN NOT NULL DEFAULT FALSE;
