-- V3.5 pipeline contract, run idempotency/fencing, artifacts and step attempts.
-- Forward-only.

ALTER TABLE processing_profiles
  ADD COLUMN purpose varchar(32) NOT NULL DEFAULT 'document_ingestion';
ALTER TABLE processing_profiles
  ADD CONSTRAINT ck_processing_profiles_purpose
  CHECK (purpose IN ('document_ingestion', 'document_parsing', 'custom'));

DROP INDEX IF EXISTS uk_pipeline_runs_version;

ALTER TABLE pipeline_runs
  ADD COLUMN origin varchar(16) NOT NULL DEFAULT 'initial',
  ADD COLUMN idempotency_key varchar(128) NOT NULL DEFAULT '',
  ADD COLUMN fence_token bigint NOT NULL DEFAULT 0,
  ADD COLUMN plan_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pipeline_runs
  ADD CONSTRAINT ck_pipeline_runs_origin
    CHECK (origin IN ('initial', 'reparse')),
  ADD CONSTRAINT ck_pipeline_runs_fence_token CHECK (fence_token >= 0);

UPDATE pipeline_runs SET idempotency_key = 'legacy:' || id;

CREATE UNIQUE INDEX uk_pipeline_runs_idempotency
  ON pipeline_runs(document_version_id, idempotency_key);
CREATE INDEX idx_pipeline_runs_version_order
  ON pipeline_runs(document_version_id, started_at DESC);

ALTER TABLE document_versions
  ADD COLUMN pipeline_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN published_run_id bigint;
ALTER TABLE document_versions
  ADD CONSTRAINT ck_document_versions_pipeline_generation
  CHECK (pipeline_generation >= 0);

CREATE TABLE pipeline_artifacts (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL,
  namespace_id bigint NOT NULL,
  run_id bigint NOT NULL,
  step_id bigint,
  "key" varchar(128) NOT NULL,
  type varchar(128) NOT NULL,
  schema_version varchar(32) NOT NULL,
  cardinality varchar(16) NOT NULL,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_pipeline_artifacts_org
    FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_pipeline_artifacts_namespace
    FOREIGN KEY (namespace_id) REFERENCES namespaces(id),
  CONSTRAINT fk_pipeline_artifacts_run
    FOREIGN KEY (run_id) REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  CONSTRAINT fk_pipeline_artifacts_step
    FOREIGN KEY (step_id) REFERENCES pipeline_steps(id) ON DELETE CASCADE,
  CONSTRAINT ck_pipeline_artifacts_cardinality
    CHECK (cardinality IN ('one', 'many')),
  CONSTRAINT ck_pipeline_artifacts_key CHECK ("key" <> ''),
  CONSTRAINT ck_pipeline_artifacts_type CHECK (type <> ''),
  CONSTRAINT ck_pipeline_artifacts_schema_version CHECK (schema_version <> '')
);
CREATE UNIQUE INDEX uk_pipeline_artifacts_public_id
  ON pipeline_artifacts(public_id);
CREATE UNIQUE INDEX uk_pipeline_artifacts_run_key
  ON pipeline_artifacts(run_id, "key");
CREATE INDEX idx_pipeline_artifacts_run ON pipeline_artifacts(run_id);
CREATE INDEX idx_pipeline_artifacts_step ON pipeline_artifacts(step_id);
CREATE INDEX idx_pipeline_artifacts_namespace ON pipeline_artifacts(namespace_id);

CREATE TABLE pipeline_step_attempts (
  id bigserial PRIMARY KEY,
  step_id bigint NOT NULL,
  attempt_no int NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'running',
  error text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  lease_expires_at timestamptz,
  CONSTRAINT fk_pipeline_step_attempts_step
    FOREIGN KEY (step_id) REFERENCES pipeline_steps(id) ON DELETE CASCADE,
  CONSTRAINT ck_pipeline_step_attempts_status
    CHECK (status IN ('running', 'succeeded', 'failed', 'timed_out')),
  CONSTRAINT ck_pipeline_step_attempts_no CHECK (attempt_no > 0)
);
CREATE UNIQUE INDEX uk_pipeline_step_attempts_step_no
  ON pipeline_step_attempts(step_id, attempt_no);

ALTER TABLE pipeline_steps
  ADD COLUMN attempt_count int NOT NULL DEFAULT 0,
  ADD COLUMN lease_expires_at timestamptz;
ALTER TABLE pipeline_steps
  ADD CONSTRAINT ck_pipeline_steps_attempt_count CHECK (attempt_count >= 0);
