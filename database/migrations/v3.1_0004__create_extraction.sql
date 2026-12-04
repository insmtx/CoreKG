-- Extraction runs and candidates for graphs. Forward only.

CREATE TABLE extraction_runs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  graph_id bigint NOT NULL REFERENCES knowledge_graphs(id),
  document_id bigint NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id bigint NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  pipeline_version varchar(32) NOT NULL,
  prompt_version varchar(32) NOT NULL,
  model_profile_id bigint,
  status varchar(16) NOT NULL DEFAULT 'queued',
  block_total integer NOT NULL DEFAULT 0,
  block_done integer NOT NULL DEFAULT 0,
  failed_blocks integer[] NOT NULL DEFAULT '{}',
  failures jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text NOT NULL DEFAULT '',
  created_by bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_extraction_runs_status CHECK (status IN (
    'queued', 'running', 'succeeded', 'failed', 'budget_exceeded'
  )),
  CONSTRAINT ck_extraction_runs_blocks CHECK (block_total >= 0 AND block_done >= 0)
);
CREATE UNIQUE INDEX uk_extraction_runs_public_id ON extraction_runs(public_id);
CREATE UNIQUE INDEX uk_extraction_runs_version
  ON extraction_runs(document_version_id, pipeline_version, prompt_version);
CREATE INDEX idx_extraction_runs_graph_status ON extraction_runs(graph_id, status);
CREATE INDEX idx_extraction_runs_space_status ON extraction_runs(space_id, status);

CREATE TABLE candidates (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  run_id bigint NOT NULL REFERENCES extraction_runs(id) ON DELETE CASCADE,
  target_type varchar(16) NOT NULL,
  payload jsonb NOT NULL,
  payload_hash varchar(64) NOT NULL,
  confidence numeric(4, 3),
  evidence_ids bigint[] NOT NULL DEFAULT '{}',
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_candidates_target CHECK (target_type IN ('entity', 'relation', 'fact', 'event')),
  CONSTRAINT ck_candidates_status CHECK (status IN (
    'proposed', 'accepted', 'rejected', 'merged', 'conflicted'
  ))
);
CREATE UNIQUE INDEX uk_candidates_public_id ON candidates(public_id);
CREATE UNIQUE INDEX uk_candidates_run_payload ON candidates(run_id, target_type, payload_hash);
CREATE INDEX idx_candidates_run_status ON candidates(run_id, status);
CREATE INDEX idx_candidates_space_status ON candidates(space_id, status);
