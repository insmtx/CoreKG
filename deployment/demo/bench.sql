-- Synthetic retrieval corpus for the demo stack. Rerunnable: replaces the bench
-- document inside the given space. Pass -v space_public_id=<id>.
\set ON_ERROR_STOP on

BEGIN;

DELETE FROM chunks
WHERE document_id IN (SELECT id FROM documents WHERE public_id = 'bench-doc-000001');
DELETE FROM passages
WHERE document_id IN (SELECT id FROM documents WHERE public_id = 'bench-doc-000001');
DELETE FROM document_versions
WHERE document_id IN (SELECT id FROM documents WHERE public_id = 'bench-doc-000001');
DELETE FROM documents WHERE public_id = 'bench-doc-000001';

WITH sp AS (
  SELECT id, org_id FROM knowledge_spaces WHERE public_id = :'space_public_id'
),
doc AS (
  INSERT INTO documents (public_id, org_id, space_id, title, mime_type, created_by)
  SELECT 'bench-doc-000001', org_id, id, 'Bench corpus', 'text/plain', 0 FROM sp
  RETURNING id, org_id, space_id
),
ver AS (
  INSERT INTO document_versions (
    public_id, org_id, space_id, document_id, version_no,
    content_hash, storage_uri, parse_status, index_status, status
  )
  SELECT 'bench-ver-000001', org_id, space_id, id, 1,
    'bench-content-hash', 'local://bench', 'parsed', 'indexed', 'active'
  FROM doc
  RETURNING id, org_id, space_id, document_id
),
prof AS (
  SELECT id FROM model_profiles WHERE scene = 'embedding' AND status = 'active' ORDER BY id LIMIT 1
),
p AS (
  INSERT INTO passages (
    public_id, org_id, space_id, document_id, document_version_id,
    section_no, content, chunker_version, status
  )
  SELECT substr(md5('bench-p-' || g), 1, 16), ver.org_id, ver.space_id,
    ver.document_id, ver.id, g, 'bench topic ' || g || ' content ' || md5(g::text), 'v1', 'active'
  FROM ver, generate_series(1, :chunks) AS g
  RETURNING id, org_id, space_id, document_id, document_version_id, section_no
),
c AS (
  INSERT INTO chunks (
    public_id, org_id, space_id, document_id, document_version_id, passage_id,
    profile_id, chunker_version, sequence, content, token_count, status
  )
  SELECT substr(md5('bench-c-' || p.id), 1, 16), p.org_id, p.space_id,
    p.document_id, p.document_version_id, p.id, prof.id, 'v1', 0,
    'bench topic ' || p.section_no || ' content ' || md5(p.section_no::text), 2, 'embedded'
  FROM p, prof
  RETURNING id, profile_id
),
vec AS (
  SELECT ('[' || string_agg(sin(j)::text, ',') || ']')::vector AS embedding
  FROM generate_series(1, 1024) AS j
)
INSERT INTO chunk_vectors (chunk_id, profile_id, embedding)
SELECT c.id, c.profile_id, vec.embedding FROM c, vec;

-- Same statement cannot see its own inserted rows; point the document at the
-- version in a follow-up statement so retrieval's current-version join matches.
UPDATE documents d
SET current_version_id = v.id
FROM document_versions v
WHERE d.public_id = 'bench-doc-000001' AND v.document_id = d.id;

COMMIT;

-- Reclaim the rows a previous rerun deleted; otherwise autovacuum competes with
-- the timed loop for the same tables. Also refreshes planner statistics.
VACUUM (ANALYZE) chunks, chunk_vectors, passages;

SELECT ('[' || string_agg(sin(j)::text, ',') || ']') AS emb
FROM generate_series(1, 1024) AS j \gset

-- Every row shares one embedding profile, so with default costs the planner
-- prefers a parallel seq scan (~200 ms at 100k). pgvector's HNSW cost estimate
-- is conservative; with a RAM-resident random_page_cost it picks the index
-- (~1 ms). Print both: the natural plan, then the tuned one used for the
-- index-capability check.
\echo NATURAL_PLAN
EXPLAIN (ANALYZE, BUFFERS)
SELECT cv.chunk_id, cv.embedding <=> :'emb'::vector AS distance
FROM chunk_vectors cv
WHERE cv.profile_id = (
  SELECT id FROM model_profiles WHERE scene = 'embedding' AND status = 'active' ORDER BY id LIMIT 1
)
ORDER BY cv.embedding <=> :'emb'::vector
LIMIT 10;

BEGIN;
SET LOCAL random_page_cost = 1.1;
\echo TUNED_PLAN
EXPLAIN (ANALYZE, BUFFERS)
SELECT cv.chunk_id, cv.embedding <=> :'emb'::vector AS distance
FROM chunk_vectors cv
WHERE cv.profile_id = (
  SELECT id FROM model_profiles WHERE scene = 'embedding' AND status = 'active' ORDER BY id LIMIT 1
)
ORDER BY cv.embedding <=> :'emb'::vector
LIMIT 10;
COMMIT;
