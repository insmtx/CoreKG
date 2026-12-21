-- V3 federated query (design §6.4, implementation plan 4).
-- Forward-only. query_sources is the source catalog (org-level rows use
-- namespace_id = 0, no namespace FK, same convention as storage/memory);
-- query_runs is append-only execution accounting that stores summary/hash/
-- counters only — never SQL, params or result rows; query_saved_results links
-- an explicit save to its storage_files table snapshot (media_kind='table').

CREATE TABLE query_sources (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  source_kind varchar(32) NOT NULL,
  owner_module varchar(64) NOT NULL,
  owner_key varchar(128) NOT NULL,
  display_name varchar(255),
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_query_sources_kind CHECK (source_kind IN (
    'internal_knowledge', 'internal_memory', 'database_connection',
    'object_files', 'olap', 'saas_api', 'plugin'
  )),
  CONSTRAINT ck_query_sources_status CHECK (status IN ('active', 'disabled', 'archived'))
);
CREATE UNIQUE INDEX uk_query_sources_public_id ON query_sources(public_id);
CREATE UNIQUE INDEX uk_query_sources_active_key
  ON query_sources(org_id, namespace_id, source_kind, owner_module, owner_key) WHERE status = 'active';
CREATE INDEX idx_query_sources_namespace_status ON query_sources(namespace_id, status);

CREATE TABLE query_runs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL,
  principal_kind varchar(16) NOT NULL,
  principal_id bigint NOT NULL,
  agent_id bigint,
  run_kind varchar(16) NOT NULL,
  source_ids bigint[] NOT NULL,
  request_summary varchar(2048) NOT NULL,
  request_sha256 varchar(64) NOT NULL,
  status varchar(16) NOT NULL,
  row_count integer NOT NULL DEFAULT 0,
  bytes_returned integer NOT NULL DEFAULT 0,
  elapsed_ms integer NOT NULL DEFAULT 0,
  truncated boolean NOT NULL DEFAULT false,
  error_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_query_runs_namespace CHECK (namespace_id > 0),
  CONSTRAINT ck_query_runs_principal CHECK (principal_kind IN ('user', 'api_key', 'plugin')),
  CONSTRAINT ck_query_runs_kind CHECK (run_kind IN ('single', 'aggregate')),
  CONSTRAINT ck_query_runs_status CHECK (status IN ('succeeded', 'failed')),
  CONSTRAINT ck_query_runs_counts CHECK (row_count >= 0 AND bytes_returned >= 0 AND elapsed_ms >= 0)
);
CREATE UNIQUE INDEX uk_query_runs_public_id ON query_runs(public_id);
CREATE INDEX idx_query_runs_namespace_created ON query_runs(namespace_id, created_at DESC);
CREATE INDEX idx_query_runs_principal_created
  ON query_runs(org_id, principal_kind, principal_id, created_at DESC);

CREATE TABLE query_saved_results (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL,
  run_id bigint NOT NULL REFERENCES query_runs(id),
  file_id bigint NOT NULL REFERENCES storage_files(id),
  title varchar(255) NOT NULL,
  schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  row_count integer NOT NULL DEFAULT 0,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_query_saved_results_namespace CHECK (namespace_id > 0),
  CONSTRAINT ck_query_saved_results_row_count CHECK (row_count >= 0),
  CONSTRAINT ck_query_saved_results_status CHECK (status IN ('active', 'archived', 'deleted'))
);
CREATE UNIQUE INDEX uk_query_saved_results_public_id ON query_saved_results(public_id);
CREATE INDEX idx_query_saved_results_namespace_status ON query_saved_results(namespace_id, status);
CREATE INDEX idx_query_saved_results_run ON query_saved_results(run_id);
