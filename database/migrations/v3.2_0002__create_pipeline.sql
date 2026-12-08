-- V3.2 pipeline run ledger: one run per document version and profile version,
-- with the compiled steps and their per-step snapshots for replay.
-- Forward only. Applied once; checksum drift fails startup.

CREATE TABLE pipeline_runs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL,
  space_id bigint NOT NULL,
  document_id bigint NOT NULL,
  document_version_id bigint NOT NULL,
  profile_id bigint NOT NULL REFERENCES processing_profiles(id) ON DELETE RESTRICT,
  profile_version int NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'running',
  current_step int NOT NULL DEFAULT 0,
  error text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT ck_pipeline_runs_status
    CHECK (status IN ('running','succeeded','blocked','failed','canceled'))
);
CREATE UNIQUE INDEX uk_pipeline_runs_public_id ON pipeline_runs(public_id);
CREATE UNIQUE INDEX uk_pipeline_runs_version ON pipeline_runs(document_version_id, profile_version);
CREATE INDEX idx_pipeline_runs_space_status ON pipeline_runs(space_id, status);

CREATE TABLE pipeline_steps (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL,
  space_id bigint NOT NULL,
  run_id bigint NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  step_no int NOT NULL,
  kind varchar(16) NOT NULL,
  plugin varchar(64) NOT NULL,
  plugin_version varchar(32) NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_hash varchar(64) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'pending',
  input_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  job_id bigint,
  error text NOT NULL DEFAULT '',
  started_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT ck_pipeline_steps_kind
    CHECK (kind IN ('source','parser','transform','index','publisher')),
  CONSTRAINT ck_pipeline_steps_status
    CHECK (status IN ('pending','running','succeeded','skipped','failed','blocked'))
);
CREATE UNIQUE INDEX uk_pipeline_steps_public_id ON pipeline_steps(public_id);
CREATE UNIQUE INDEX uk_pipeline_steps_order ON pipeline_steps(run_id, step_no);
CREATE INDEX idx_pipeline_steps_space_status ON pipeline_steps(space_id, status);

ALTER TABLE document_versions ADD COLUMN profile_version int NOT NULL DEFAULT 0;
