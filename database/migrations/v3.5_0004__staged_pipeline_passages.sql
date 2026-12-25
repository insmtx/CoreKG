-- V3.5 staged pipeline passages: run-scoped passages/chunks and publish gating.
-- Forward-only.

ALTER TABLE passages ADD COLUMN run_id bigint;
ALTER TABLE passages
  ADD CONSTRAINT fk_passages_run
  FOREIGN KEY (run_id) REFERENCES pipeline_runs(id) ON DELETE RESTRICT;

ALTER TABLE chunks ADD COLUMN run_id bigint;
ALTER TABLE chunks
  ADD CONSTRAINT fk_chunks_run
  FOREIGN KEY (run_id) REFERENCES pipeline_runs(id) ON DELETE RESTRICT;

ALTER TABLE passages DROP CONSTRAINT ck_passages_status;
ALTER TABLE passages
  ADD CONSTRAINT ck_passages_status
  CHECK (status IN ('active', 'staged', 'invalid'));

DROP INDEX uk_passages_section;
CREATE UNIQUE INDEX uk_passages_section
  ON passages(document_version_id, run_id, chunker_version, section_no)
  NULLS NOT DISTINCT;

CREATE INDEX idx_passages_run ON passages(run_id);
CREATE INDEX idx_passages_version_run ON passages(document_version_id, run_id);
CREATE INDEX idx_chunks_run ON chunks(run_id);
