ALTER TABLE commercial_cases DROP CONSTRAINT commercial_cases_kind_check;
ALTER TABLE commercial_cases ADD CONSTRAINT commercial_cases_kind_check CHECK
  (kind IN ('offer','variation','alternative','subcontract','measurement','procurement','calculation','invoice','progress_invoice','final_invoice','inquiry'));

ALTER TABLE commercial_cases DROP CONSTRAINT commercial_cases_project_required;
ALTER TABLE commercial_cases ADD CONSTRAINT commercial_cases_project_required CHECK
  (project_id IS NOT NULL OR kind IN ('offer','alternative','inquiry')
   OR (parent_case_id IS NOT NULL AND kind IN ('measurement','calculation','procurement','subcontract','invoice','progress_invoice','final_invoice')));

ALTER TABLE commercial_documents
  ADD COLUMN source_project_file_id BIGINT,
  ADD COLUMN source_project_file_version BIGINT,
  ADD CONSTRAINT commercial_documents_project_file_source CHECK (
    (source_project_file_id IS NULL) = (source_project_file_version IS NULL)
  );
CREATE INDEX commercial_documents_source_document ON commercial_documents(source_document_id);
