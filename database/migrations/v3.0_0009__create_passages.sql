-- V3 passages, chunks and optional pgvector storage. Forward-only.
-- pg_trgm is a contrib standard part; a missing extension fails the migration.
-- pgvector is optional: without it the schema has no chunk_vectors and the
-- service degrades to lexical-only retrieval.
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

CREATE TABLE passages (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  document_id bigint NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id bigint NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  section_no integer NOT NULL,
  heading_path text[] NOT NULL DEFAULT '{}',
  content text NOT NULL DEFAULT '',
  content_type varchar(16) NOT NULL DEFAULT 'text',
  token_count integer NOT NULL DEFAULT 0,
  page_start integer,
  page_end integer,
  block_refs text[] NOT NULL DEFAULT '{}',
  chunker_version varchar(16) NOT NULL DEFAULT 'v1',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_passages_content_type
    CHECK (content_type IN ('text', 'table', 'figure', 'mixed')),
  CONSTRAINT ck_passages_status CHECK (status IN ('active', 'invalid')),
  CONSTRAINT ck_passages_section_no CHECK (section_no > 0),
  CONSTRAINT ck_passages_tokens CHECK (token_count >= 0),
  CONSTRAINT ck_passages_pages CHECK (
    (page_start IS NULL OR page_start > 0) AND
    (page_end IS NULL OR page_end >= page_start)
  )
);
CREATE UNIQUE INDEX uk_passages_public_id ON passages(public_id);
CREATE UNIQUE INDEX uk_passages_section
  ON passages(document_version_id, chunker_version, section_no);
CREATE INDEX idx_passages_space_status ON passages(space_id, status);
CREATE INDEX idx_passages_version ON passages(document_version_id);
CREATE INDEX idx_passages_document ON passages(document_id);

CREATE TABLE chunks (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  document_id bigint NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version_id bigint NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  passage_id bigint NOT NULL REFERENCES passages(id) ON DELETE CASCADE,
  -- NULL means lexical-only: the chunk exists but has no embedding profile yet.
  profile_id bigint,
  chunker_version varchar(16) NOT NULL DEFAULT 'v1',
  sequence integer NOT NULL,
  content text NOT NULL DEFAULT '',
  content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  token_count integer NOT NULL DEFAULT 0,
  visibility varchar(16) NOT NULL DEFAULT 'space',
  acl_read bigint[] NOT NULL DEFAULT '{}',
  acl_truncated boolean NOT NULL DEFAULT FALSE,
  status varchar(16) NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_chunks_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_chunks_status
    CHECK (status IN ('pending', 'embedded', 'lexical', 'failed', 'invalid')),
  CONSTRAINT ck_chunks_sequence CHECK (sequence >= 0),
  CONSTRAINT ck_chunks_tokens CHECK (token_count >= 0)
);
CREATE UNIQUE INDEX uk_chunks_public_id ON chunks(public_id);
CREATE UNIQUE INDEX uk_chunks_seq
  ON chunks(passage_id, profile_id, sequence) NULLS NOT DISTINCT;
CREATE INDEX idx_chunks_space_status ON chunks(space_id, status);
CREATE INDEX idx_chunks_version ON chunks(document_version_id);
CREATE INDEX idx_chunks_tsv ON chunks USING gin(content_tsv);
CREATE INDEX idx_chunks_trgm ON chunks USING gin(content gin_trgm_ops);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    CREATE TABLE chunk_vectors (
      chunk_id bigint NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      profile_id bigint NOT NULL REFERENCES model_profiles(id) ON DELETE CASCADE,
      embedding vector(1024) NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uk_chunk_vectors ON chunk_vectors(chunk_id, profile_id);
    CREATE INDEX idx_chunk_vectors_hnsw
      ON chunk_vectors USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64);
  END IF;
END $$;
