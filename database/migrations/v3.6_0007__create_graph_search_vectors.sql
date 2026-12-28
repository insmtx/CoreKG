-- Graph search vectors (graph core capabilities stage 1 task 1.5, design
-- §6.4/§9): derived entity embedding projections for semantic search and
-- resolution blocking. Forward-only; pgvector stays optional — without the
-- extension the table is absent, index jobs no-op and search degrades with
-- `vector_unavailable` (same guard style as v3.4_0002).
--
-- Derived projection, not a knowledge object: no public_id, no FK on
-- target_id (hard-deleted targets are removed by the index consumer).
-- target_type is 'entity' in stage 1; other kinds arrive with Task 3.3.
--
-- Extension objects live in public while migrations may run with a scoped
-- search_path (integration tests), so make public visible for this transaction.

DO $$
BEGIN
  PERFORM set_config('search_path', current_setting('search_path') || ',public', true);
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector SCHEMA public;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    CREATE TABLE graph_search_vectors (
      id bigserial PRIMARY KEY,
      org_id bigint NOT NULL REFERENCES organizations(id),
      namespace_id bigint NOT NULL,
      target_type varchar(16) NOT NULL,
      target_id bigint NOT NULL,
      target_public_id varchar(16) NOT NULL,
      target_version int NOT NULL,
      content_hash varchar(64) NOT NULL,
      model_profile_id bigint NOT NULL REFERENCES model_profiles(id) ON DELETE CASCADE,
      embedding vector(1024) NOT NULL,
      status varchar(16) NOT NULL DEFAULT 'building',
      indexed_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ck_graph_search_vectors_status CHECK (status IN ('building', 'active', 'stale'))
    );
    CREATE UNIQUE INDEX uk_graph_search_vectors_target
      ON graph_search_vectors(namespace_id, target_type, target_id, model_profile_id);
    CREATE INDEX idx_graph_search_vectors_namespace_status
      ON graph_search_vectors(namespace_id, status);
    CREATE INDEX idx_graph_search_vectors_hnsw
      ON graph_search_vectors USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64);
  END IF;
END $$;
