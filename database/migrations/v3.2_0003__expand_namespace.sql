-- Expand half of Organization -> Namespace. Forward-only.
-- Existing workspace/space structures stay in place for the contract window.

CREATE TABLE namespaces (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_namespaces_status CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX uk_namespaces_public_id ON namespaces(public_id);

INSERT INTO namespaces (id, public_id, org_id, name, description, status, created_by, created_at, updated_at)
SELECT id, public_id, org_id, name, description, status, 0, created_at, updated_at
FROM knowledge_spaces;
SELECT setval(
  pg_get_serial_sequence('namespaces', 'id'),
  COALESCE((SELECT MAX(id) FROM namespaces), 1),
  true
);

-- Merging workspaces can expose same-named spaces in one org; keep names unique.
WITH duplicates AS (
  SELECT id, row_number() OVER (PARTITION BY org_id, lower(name) ORDER BY id) AS rn
  FROM namespaces
)
UPDATE namespaces n
SET name = n.name || ' (' || n.id || ')'
FROM duplicates d
WHERE n.id = d.id AND d.rn > 1;

CREATE UNIQUE INDEX uk_namespaces_org_name ON namespaces(org_id, lower(name));
CREATE INDEX idx_namespaces_org_status ON namespaces(org_id, status);

-- Every table with space_id gets a parallel namespace_id backfilled from it.
ALTER TABLE audit_logs ADD COLUMN namespace_id bigint;
ALTER TABLE role_bindings ADD COLUMN namespace_id bigint;
ALTER TABLE resource_acl ADD COLUMN namespace_id bigint;
ALTER TABLE policy_rules ADD COLUMN namespace_id bigint;
ALTER TABLE api_key_scopes ADD COLUMN namespace_id bigint;
ALTER TABLE jobs ADD COLUMN namespace_id bigint;
ALTER TABLE outbox_events ADD COLUMN namespace_id bigint;
ALTER TABLE documents ADD COLUMN namespace_id bigint;
ALTER TABLE document_versions ADD COLUMN namespace_id bigint;
ALTER TABLE document_nodes ADD COLUMN namespace_id bigint;
ALTER TABLE evidences ADD COLUMN namespace_id bigint;
ALTER TABLE sources ADD COLUMN namespace_id bigint;
ALTER TABLE source_versions ADD COLUMN namespace_id bigint;
ALTER TABLE sync_records ADD COLUMN namespace_id bigint;
ALTER TABLE excel_sheets ADD COLUMN namespace_id bigint;
ALTER TABLE passages ADD COLUMN namespace_id bigint;
ALTER TABLE chunks ADD COLUMN namespace_id bigint;
ALTER TABLE qa_pairs ADD COLUMN namespace_id bigint;
ALTER TABLE uploads ADD COLUMN namespace_id bigint;
ALTER TABLE entities ADD COLUMN namespace_id bigint;
ALTER TABLE entity_aliases ADD COLUMN namespace_id bigint;
ALTER TABLE relations ADD COLUMN namespace_id bigint;
ALTER TABLE facts ADD COLUMN namespace_id bigint;
ALTER TABLE events ADD COLUMN namespace_id bigint;
ALTER TABLE resolution_candidates ADD COLUMN namespace_id bigint;
ALTER TABLE entity_merges ADD COLUMN namespace_id bigint;
ALTER TABLE entity_splits ADD COLUMN namespace_id bigint;
ALTER TABLE knowledge_graphs ADD COLUMN namespace_id bigint;
ALTER TABLE extraction_runs ADD COLUMN namespace_id bigint;
ALTER TABLE candidates ADD COLUMN namespace_id bigint;
ALTER TABLE review_tasks ADD COLUMN namespace_id bigint;
ALTER TABLE publish_records ADD COLUMN namespace_id bigint;
ALTER TABLE api_call_logs ADD COLUMN namespace_id bigint;
ALTER TABLE api_quotas ADD COLUMN namespace_id bigint;
ALTER TABLE processing_profiles ADD COLUMN namespace_id bigint;
ALTER TABLE pipeline_runs ADD COLUMN namespace_id bigint;
ALTER TABLE pipeline_steps ADD COLUMN namespace_id bigint;

UPDATE audit_logs SET namespace_id = space_id;
UPDATE role_bindings SET namespace_id = space_id;
UPDATE resource_acl SET namespace_id = space_id;
UPDATE policy_rules SET namespace_id = space_id;
UPDATE api_key_scopes SET namespace_id = space_id;
UPDATE jobs SET namespace_id = space_id;
UPDATE outbox_events SET namespace_id = space_id;
UPDATE documents SET namespace_id = space_id;
UPDATE document_versions SET namespace_id = space_id;
UPDATE document_nodes SET namespace_id = space_id;
UPDATE evidences SET namespace_id = space_id;
UPDATE sources SET namespace_id = space_id;
UPDATE source_versions SET namespace_id = space_id;
UPDATE sync_records SET namespace_id = space_id;
UPDATE excel_sheets SET namespace_id = space_id;
UPDATE passages SET namespace_id = space_id;
UPDATE chunks SET namespace_id = space_id;
UPDATE qa_pairs SET namespace_id = space_id;
UPDATE uploads SET namespace_id = space_id;
UPDATE entities SET namespace_id = space_id;
UPDATE entity_aliases SET namespace_id = space_id;
UPDATE relations SET namespace_id = space_id;
UPDATE facts SET namespace_id = space_id;
UPDATE events SET namespace_id = space_id;
UPDATE resolution_candidates SET namespace_id = space_id;
UPDATE entity_merges SET namespace_id = space_id;
UPDATE entity_splits SET namespace_id = space_id;
UPDATE knowledge_graphs SET namespace_id = space_id;
UPDATE extraction_runs SET namespace_id = space_id;
UPDATE candidates SET namespace_id = space_id;
UPDATE review_tasks SET namespace_id = space_id;
UPDATE publish_records SET namespace_id = space_id;
UPDATE api_call_logs SET namespace_id = space_id;
UPDATE api_quotas SET namespace_id = space_id;
UPDATE processing_profiles SET namespace_id = space_id;
UPDATE pipeline_runs SET namespace_id = space_id;
UPDATE pipeline_steps SET namespace_id = space_id;

-- Tables without a status column get a namespace_id-only index.
CREATE INDEX idx_audit_logs_namespace ON audit_logs(namespace_id);
CREATE INDEX idx_role_bindings_namespace ON role_bindings(namespace_id);
CREATE INDEX idx_resource_acl_namespace ON resource_acl(namespace_id);
CREATE INDEX idx_policy_rules_namespace_status ON policy_rules(namespace_id, status);
CREATE INDEX idx_api_key_scopes_namespace ON api_key_scopes(namespace_id);
CREATE INDEX idx_jobs_namespace_status ON jobs(namespace_id, status);
CREATE INDEX idx_outbox_events_namespace_status ON outbox_events(namespace_id, status);
CREATE INDEX idx_documents_namespace_status ON documents(namespace_id, status);
CREATE INDEX idx_document_versions_namespace_status ON document_versions(namespace_id, status);
CREATE INDEX idx_document_nodes_namespace ON document_nodes(namespace_id);
CREATE INDEX idx_evidences_namespace_status ON evidences(namespace_id, status);
CREATE INDEX idx_sources_namespace_status ON sources(namespace_id, status);
CREATE INDEX idx_source_versions_namespace ON source_versions(namespace_id);
CREATE INDEX idx_sync_records_namespace ON sync_records(namespace_id);
CREATE INDEX idx_excel_sheets_namespace_status ON excel_sheets(namespace_id, status);
CREATE INDEX idx_passages_namespace_status ON passages(namespace_id, status);
CREATE INDEX idx_chunks_namespace_status ON chunks(namespace_id, status);
CREATE INDEX idx_qa_pairs_namespace_status ON qa_pairs(namespace_id, status);
CREATE INDEX idx_uploads_namespace_status ON uploads(namespace_id, status);
CREATE INDEX idx_entities_namespace_status ON entities(namespace_id, status);
CREATE INDEX idx_entity_aliases_namespace ON entity_aliases(namespace_id);
CREATE INDEX idx_relations_namespace_status ON relations(namespace_id, status);
CREATE INDEX idx_facts_namespace_status ON facts(namespace_id, status);
CREATE INDEX idx_events_namespace_status ON events(namespace_id, status);
CREATE INDEX idx_resolution_candidates_namespace_status ON resolution_candidates(namespace_id, status);
CREATE INDEX idx_entity_merges_namespace ON entity_merges(namespace_id);
CREATE INDEX idx_entity_splits_namespace ON entity_splits(namespace_id);
CREATE INDEX idx_knowledge_graphs_namespace_status ON knowledge_graphs(namespace_id, status);
CREATE INDEX idx_extraction_runs_namespace_status ON extraction_runs(namespace_id, status);
CREATE INDEX idx_candidates_namespace_status ON candidates(namespace_id, status);
CREATE INDEX idx_review_tasks_namespace_status ON review_tasks(namespace_id, status);
CREATE INDEX idx_publish_records_namespace ON publish_records(namespace_id);
CREATE INDEX idx_api_call_logs_namespace_status ON api_call_logs(namespace_id, status);
CREATE INDEX idx_api_quotas_namespace ON api_quotas(namespace_id);
CREATE INDEX idx_processing_profiles_namespace_status ON processing_profiles(namespace_id, status);
CREATE INDEX idx_pipeline_runs_namespace_status ON pipeline_runs(namespace_id, status);
CREATE INDEX idx_pipeline_steps_namespace_status ON pipeline_steps(namespace_id, status);

-- Grants and chat sessions used paired/array space columns instead of space_id.
ALTER TABLE space_grants
  ADD COLUMN org_id bigint,
  ADD COLUMN src_namespace_id bigint,
  ADD COLUMN dst_namespace_id bigint;
UPDATE space_grants g
SET org_id = COALESCE(
      (SELECT s.org_id FROM knowledge_spaces s WHERE s.id = g.src_space_id),
      (SELECT s.org_id FROM knowledge_spaces s WHERE s.id = g.dst_space_id)
    ),
    src_namespace_id = g.src_space_id,
    dst_namespace_id = g.dst_space_id
WHERE g.org_id IS NULL OR g.src_namespace_id IS NULL OR g.dst_namespace_id IS NULL;
CREATE INDEX idx_space_grants_src_namespace ON space_grants(src_namespace_id);
CREATE INDEX idx_space_grants_dst_namespace ON space_grants(dst_namespace_id);

ALTER TABLE chat_sessions ADD COLUMN namespace_ids bigint[];
UPDATE chat_sessions SET namespace_ids = space_ids;

-- Tags and lexicons move from org scope to namespace scope.
ALTER TABLE tag_groups ADD COLUMN namespace_id bigint;
ALTER TABLE tags ADD COLUMN namespace_id bigint;
ALTER TABLE lexicon_entries ADD COLUMN namespace_id bigint;

-- Orgs with org-level tag/lexicon data but no active namespace get a default home.
INSERT INTO namespaces (public_id, org_id, name, description, status, created_by)
SELECT
  substr(md5('default-namespace:' || o.id::text), 1, 16),
  o.id,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM namespaces n WHERE n.org_id = o.id AND lower(n.name) = lower('默认命名空间')
    ) THEN '默认命名空间 (' || o.id || ')'
    ELSE '默认命名空间'
  END,
  '',
  'active',
  0
FROM organizations o
WHERE NOT EXISTS (
    SELECT 1 FROM namespaces n WHERE n.org_id = o.id AND n.status = 'active'
  )
  AND (
    EXISTS (SELECT 1 FROM tag_groups tg WHERE tg.org_id = o.id)
    OR EXISTS (SELECT 1 FROM tags t WHERE t.org_id = o.id)
    OR EXISTS (SELECT 1 FROM lexicon_entries le WHERE le.org_id = o.id)
  );

UPDATE tag_groups tg
SET namespace_id = (
  SELECT n.id FROM namespaces n
  WHERE n.org_id = tg.org_id AND n.status = 'active'
  ORDER BY n.created_at ASC, n.id ASC
  LIMIT 1
)
WHERE tg.namespace_id IS NULL;
UPDATE tags t
SET namespace_id = (
  SELECT n.id FROM namespaces n
  WHERE n.org_id = t.org_id AND n.status = 'active'
  ORDER BY n.created_at ASC, n.id ASC
  LIMIT 1
)
WHERE t.namespace_id IS NULL;
UPDATE lexicon_entries le
SET namespace_id = (
  SELECT n.id FROM namespaces n
  WHERE n.org_id = le.org_id AND n.status = 'active'
  ORDER BY n.created_at ASC, n.id ASC
  LIMIT 1
)
WHERE le.namespace_id IS NULL;

CREATE INDEX idx_tag_groups_namespace_status ON tag_groups(namespace_id, status);
CREATE INDEX idx_tags_namespace_status ON tags(namespace_id, status);
CREATE INDEX idx_lexicon_entries_namespace_status ON lexicon_entries(namespace_id, status);

-- Replace org-wide uniqueness with namespace-wide uniqueness.
DROP INDEX uk_tag_groups_name;
DROP INDEX uk_tags_name;
DROP INDEX uk_lexicon_word;
CREATE UNIQUE INDEX uk_tag_groups_namespace_name
  ON tag_groups(namespace_id, lower(name))
  WHERE status = 'active';
CREATE UNIQUE INDEX uk_tags_namespace_name
  ON tags(namespace_id, group_id, lower(name))
  WHERE status = 'active';
CREATE UNIQUE INDEX uk_lexicon_namespace_word
  ON lexicon_entries(namespace_id, kind, lower(word))
  WHERE status = 'active';
