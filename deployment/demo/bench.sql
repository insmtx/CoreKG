-- Synthetic retrieval corpus for the demo stack. Rerunnable: replaces the bench document.
\set ON_ERROR_STOP on

BEGIN;

DELETE FROM chunks
WHERE document_id IN (SELECT id FROM documents WHERE public_id = 'bench-doc-000001');
DELETE FROM passages
WHERE document_id IN (SELECT id FROM documents WHERE public_id = 'bench-doc-000001');
DELETE FROM document_versions
WHERE document_id IN (SELECT id FROM documents WHERE public_id = 'bench-doc-000001');
DELETE FROM documents WHERE public_id = 'bench-doc-000001';

WITH org AS (SELECT id FROM organizations ORDER BY id LIMIT 1),
ws AS (
  INSERT INTO knowledge_workspaces (public_id, org_id, name)
  SELECT 'bench-ws-0000001', id, 'Bench' FROM org
  ON CONFLICT (org_id, name) DO UPDATE SET name = EXCLUDED.name
  RETURNING id, org_id
),
sp AS (
  INSERT INTO knowledge_spaces (public_id, org_id, workspace_id, name)
  SELECT 'bench-sp-0000001', org_id, id, 'Bench' FROM ws
  ON CONFLICT (workspace_id, name) DO UPDATE SET name = EXCLUDED.name
  RETURNING id, org_id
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
current AS (
  UPDATE documents d SET current_version_id = ver.id FROM ver WHERE d.id = ver.document_id
  RETURNING d.id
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
    ver.document_id, ver.id, g, 'bench content ' || g, 'v1', 'active'
  FROM ver, generate_series(1, :chunks) AS g
  RETURNING id, org_id, space_id, document_id, document_version_id
),
c AS (
  INSERT INTO chunks (
    public_id, org_id, space_id, document_id, document_version_id, passage_id,
    profile_id, chunker_version, sequence, content, token_count, status
  )
  SELECT substr(md5('bench-c-' || p.id), 1, 16), p.org_id, p.space_id,
    p.document_id, p.document_version_id, p.id, prof.id, 'v1', 0,
    'bench content', 2, 'embedded'
  FROM p, prof
  RETURNING id, profile_id
),
vec AS (
  SELECT ('[' || string_agg(sin(j)::text, ',') || ']')::vector AS embedding
  FROM generate_series(1, 1024) AS j
)
INSERT INTO chunk_vectors (chunk_id, profile_id, embedding)
SELECT c.id, c.profile_id, vec.embedding FROM c, vec;

COMMIT;

ANALYZE chunks;
ANALYZE chunk_vectors;
ANALYZE passages;

EXPLAIN (ANALYZE, BUFFERS)
SELECT c.id, p.id AS passage_id, cv.embedding <=> (
  SELECT ('[' || string_agg(sin(j)::text, ',') || ']')::vector
  FROM generate_series(1, 1024) AS j
) AS distance
FROM chunks c
JOIN passages p ON p.id = c.passage_id
JOIN chunk_vectors cv ON cv.chunk_id = c.id AND cv.profile_id = c.profile_id
WHERE c.status = 'embedded'
  AND c.profile_id = (
    SELECT id FROM model_profiles WHERE scene = 'embedding' AND status = 'active' ORDER BY id LIMIT 1
  )
ORDER BY cv.embedding <=> (
  SELECT ('[' || string_agg(sin(j)::text, ',') || ']')::vector
  FROM generate_series(1, 1024) AS j
)
LIMIT 10;
