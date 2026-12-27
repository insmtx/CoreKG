-- V3.6 task 2.3: extraction run snapshots, input budget and block-level retries.
-- Forward only. Applied once; checksum drift fails startup.
-- effective_ontology_version_id already exists (v3.6_0002); not re-added here.

ALTER TABLE extraction_runs ADD COLUMN max_input_chars integer NOT NULL DEFAULT 200000;
ALTER TABLE extraction_runs
  ADD CONSTRAINT ck_extraction_runs_max_input_chars
  CHECK (max_input_chars BETWEEN 1 AND 2000000);

ALTER TABLE extraction_runs ADD COLUMN retry_count integer NOT NULL DEFAULT 0;
ALTER TABLE extraction_runs
  ADD CONSTRAINT ck_extraction_runs_retry_count CHECK (retry_count >= 0);

-- Reproducible input snapshot (schema_version 1); legacy rows keep '{}'.
ALTER TABLE extraction_runs ADD COLUMN run_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;
-- Reference to the persisted actual outputs (block rows) with a content hash.
ALTER TABLE extraction_runs ADD COLUMN output_snapshot_ref jsonb;

-- Idempotency now includes the model profile; NULL profiles stay distinct-free.
DROP INDEX uk_extraction_runs_version;
CREATE UNIQUE INDEX uk_extraction_runs_version
  ON extraction_runs(document_version_id, pipeline_version, prompt_version, model_profile_id)
  NULLS NOT DISTINCT;

-- One row per planned block; org/namespace derive through the parent run FK.
CREATE TABLE extraction_run_blocks (
  id bigserial PRIMARY KEY,
  run_id bigint NOT NULL REFERENCES extraction_runs(id) ON DELETE CASCADE,
  block_index integer NOT NULL,
  input_hash varchar(64) NOT NULL,
  passage_ids bigint[] NOT NULL DEFAULT '{}',
  status varchar(16) NOT NULL DEFAULT 'queued',
  attempt integer NOT NULL DEFAULT 1,
  error text NOT NULL DEFAULT '',
  output_snapshot jsonb,
  output_content_hash varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_extraction_run_blocks_status CHECK (status IN (
    'queued', 'running', 'succeeded', 'failed', 'skipped_budget'
  ))
);
CREATE UNIQUE INDEX uk_extraction_run_blocks_input
  ON extraction_run_blocks(run_id, block_index, input_hash);
CREATE INDEX idx_extraction_run_blocks_run_status
  ON extraction_run_blocks(run_id, status);
