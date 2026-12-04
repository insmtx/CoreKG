-- V3 sources and sync bookkeeping. Forward-only.
-- documents.source_id is added here because 0006 must not depend on this file.

CREATE TABLE sources (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  source_type varchar(32) NOT NULL,
  name varchar(128) NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  sync_mode varchar(16) NOT NULL DEFAULT 'manual',
  schedule_cron varchar(64) NOT NULL DEFAULT '',
  sync_status varchar(16) NOT NULL DEFAULT 'idle',
  last_sync_at timestamptz,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_sources_type
    CHECK (source_type IN ('file', 'web', 'database', 'business_record', 'api', 'manual')),
  CONSTRAINT ck_sources_sync_mode CHECK (sync_mode IN ('manual', 'schedule')),
  CONSTRAINT ck_sources_sync_status
    CHECK (sync_status IN ('idle', 'syncing', 'succeeded', 'failed')),
  CONSTRAINT ck_sources_status CHECK (status IN ('active', 'disabled', 'deleted'))
);
CREATE UNIQUE INDEX uk_sources_public_id ON sources(public_id);
CREATE UNIQUE INDEX uk_sources_space_name ON sources(space_id, name) WHERE status <> 'deleted';
CREATE INDEX idx_sources_space_status ON sources(space_id, status);

CREATE TABLE source_versions (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  source_id bigint NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
  external_id varchar(256) NOT NULL,
  external_revision varchar(128) NOT NULL DEFAULT '',
  content_hash varchar(64) NOT NULL,
  mime_type varchar(128) NOT NULL DEFAULT '',
  storage_uri varchar(512) NOT NULL,
  document_id bigint REFERENCES documents(id) ON DELETE SET NULL,
  document_version_id bigint REFERENCES document_versions(id) ON DELETE SET NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_source_versions_public_id ON source_versions(public_id);
CREATE UNIQUE INDEX uk_source_versions_hash
  ON source_versions(source_id, external_id, content_hash);
CREATE INDEX idx_source_versions_document ON source_versions(document_id);

CREATE TABLE sync_records (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  source_id bigint NOT NULL REFERENCES sources(id) ON DELETE RESTRICT,
  job_id bigint NOT NULL DEFAULT 0,
  mode varchar(16) NOT NULL DEFAULT 'manual',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  result varchar(16) NOT NULL DEFAULT 'running',
  created_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  deleted_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  error text NOT NULL DEFAULT '',
  cursor_before jsonb NOT NULL DEFAULT '{}'::jsonb,
  cursor_after jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT ck_sync_records_result
    CHECK (result IN ('running', 'succeeded', 'partial', 'failed'))
);
CREATE UNIQUE INDEX uk_sync_records_public_id ON sync_records(public_id);
CREATE INDEX idx_sync_records_source ON sync_records(source_id, started_at DESC);
-- One running sync per source, enforced in the database instead of advisory locks.
CREATE UNIQUE INDEX uk_sync_records_running
  ON sync_records(source_id) WHERE result = 'running';

CREATE TABLE source_cursors (
  source_id bigint PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  cursor jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE documents
  ADD CONSTRAINT fk_documents_source
  FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE SET NULL;
