-- V3 agents and long-term memory (design §6.3, implementation plan 2).
-- Forward-only. pg_trgm backs the lexical conflict/recall fallback; pgvector
-- stays optional: without the extension there is no memory_vectors table and
-- recall degrades to trigram similarity, same guard style as v3.0_0009.
--
-- Extension objects live in public while migrations may run with a scoped
-- search_path (integration tests), so make public visible for this transaction.

DO $$
BEGIN
  PERFORM set_config('search_path', current_setting('search_path') || ',public', true);
END $$;

CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector SCHEMA public;
  END IF;
END $$;

CREATE TABLE agents (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  name varchar(128) NOT NULL,
  description text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_agents_status CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX uk_agents_public_id ON agents(public_id);
CREATE UNIQUE INDEX uk_agents_active_name ON agents(org_id, name) WHERE status = 'active';
CREATE INDEX idx_agents_namespace_status ON agents(namespace_id, status);

CREATE TABLE memory_items (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  scope_type varchar(16) NOT NULL,
  subject_user_id bigint REFERENCES users(id),
  subject_agent_id bigint REFERENCES agents(id),
  memory_type varchar(16) NOT NULL,
  content text NOT NULL,
  content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  structured jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash varchar(64) NOT NULL,
  importance numeric(5,4) NOT NULL DEFAULT 0.5,
  confidence numeric(5,4) NOT NULL DEFAULT 0.5,
  sensitivity varchar(16) NOT NULL DEFAULT 'internal',
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Kept as plain bigints: memory_versions references memory_items, a row-level
  -- back pointer with an FK would be a circular dependency.
  current_version_id bigint,
  superseded_by_id bigint,
  valid_from timestamptz,
  valid_to timestamptz,
  last_accessed_at timestamptz,
  access_count integer NOT NULL DEFAULT 0,
  expires_at timestamptz,
  retention_class varchar(32) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_memory_items_scope CHECK (scope_type IN ('user', 'user_agent', 'agent', 'namespace')),
  CONSTRAINT ck_memory_items_type CHECK (memory_type IN ('episodic', 'semantic', 'procedural', 'summary')),
  CONSTRAINT ck_memory_items_subject CHECK (
    (scope_type = 'user' AND subject_user_id IS NOT NULL AND subject_agent_id IS NULL) OR
    (scope_type = 'user_agent' AND subject_user_id IS NOT NULL AND subject_agent_id IS NOT NULL) OR
    (scope_type = 'agent' AND subject_user_id IS NULL AND subject_agent_id IS NOT NULL) OR
    (scope_type = 'namespace' AND subject_user_id IS NULL AND subject_agent_id IS NULL)
  ),
  CONSTRAINT ck_memory_items_namespace CHECK (
    (scope_type = 'namespace' AND namespace_id > 0) OR
    (scope_type <> 'namespace' AND namespace_id = 0)
  ),
  CONSTRAINT ck_memory_items_sensitivity CHECK (sensitivity IN ('public', 'internal', 'confidential', 'restricted')),
  CONSTRAINT ck_memory_items_status CHECK (status IN ('active', 'superseded', 'archived', 'forgotten')),
  CONSTRAINT ck_memory_items_scores CHECK (
    importance >= 0 AND importance <= 1 AND confidence >= 0 AND confidence <= 1
  ),
  CONSTRAINT ck_memory_items_access CHECK (access_count >= 0),
  CONSTRAINT ck_memory_items_validity CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX uk_memory_items_public_id ON memory_items(public_id);
CREATE INDEX idx_memory_items_namespace_status ON memory_items(namespace_id, status);
CREATE INDEX idx_memory_items_scope_subject
  ON memory_items(org_id, scope_type, subject_user_id, subject_agent_id, status);
CREATE INDEX idx_memory_items_expires_at ON memory_items(expires_at);
CREATE INDEX idx_memory_items_tsv ON memory_items USING gin(content_tsv);
CREATE INDEX idx_memory_items_trgm ON memory_items USING gin(content gin_trgm_ops);

CREATE TABLE memory_versions (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  memory_id bigint NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
  version_no integer NOT NULL,
  content text NOT NULL,
  structured jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash varchar(64) NOT NULL,
  importance numeric(5,4) NOT NULL DEFAULT 0.5,
  confidence numeric(5,4) NOT NULL DEFAULT 0.5,
  sensitivity varchar(16) NOT NULL DEFAULT 'internal',
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_memory_versions_no CHECK (version_no > 0),
  CONSTRAINT ck_memory_versions_status CHECK (status IN ('active', 'superseded')),
  CONSTRAINT ck_memory_versions_sensitivity CHECK (sensitivity IN ('public', 'internal', 'confidential', 'restricted')),
  CONSTRAINT ck_memory_versions_scores CHECK (
    importance >= 0 AND importance <= 1 AND confidence >= 0 AND confidence <= 1
  )
);
CREATE UNIQUE INDEX uk_memory_versions_public_id ON memory_versions(public_id);
CREATE UNIQUE INDEX uk_memory_versions_no ON memory_versions(memory_id, version_no);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    CREATE TABLE memory_vectors (
      memory_id bigint NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
      memory_version_id bigint NOT NULL REFERENCES memory_versions(id) ON DELETE CASCADE,
      profile_id bigint NOT NULL REFERENCES model_profiles(id) ON DELETE CASCADE,
      embedding vector(1024) NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uk_memory_vectors
      ON memory_vectors(memory_id, memory_version_id, profile_id);
    CREATE INDEX idx_memory_vectors_hnsw
      ON memory_vectors USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64);
  END IF;
END $$;
