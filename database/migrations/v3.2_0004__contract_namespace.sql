-- Contract half of Organization -> Namespace. Forward-only.
--
-- Contract approval: M1 namespace migration is approved to drop the legacy
-- workspace/space schema, columns, constraints and indexes after the write
-- window has closed. See docs/design/V3_0_命名空间与插件架构.md (P3) and
-- docs/contributing/migration-spec.md (Expand -> Migrate -> Contract).

-- Namespace visibility was previously stored on knowledge_spaces.
ALTER TABLE namespaces
  ADD COLUMN public_scope varchar(16) NOT NULL DEFAULT 'custom',
  ADD CONSTRAINT ck_namespaces_public_scope CHECK (public_scope IN ('company', 'custom'));
UPDATE namespaces n
SET public_scope = s.public_scope
FROM knowledge_spaces s
WHERE s.id = n.id;
CREATE INDEX idx_namespaces_org_scope ON namespaces(org_id, public_scope, status);

-- Cross-namespace grants keep their identity while moving to the namespace table.
CREATE TABLE namespace_grants (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  src_namespace_id bigint NOT NULL REFERENCES namespaces(id),
  dst_namespace_id bigint NOT NULL REFERENCES namespaces(id),
  action varchar(32) NOT NULL,
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_namespace_grants_distinct CHECK (src_namespace_id <> dst_namespace_id)
);
INSERT INTO namespace_grants (
  id, public_id, org_id, src_namespace_id, dst_namespace_id, action, created_by, created_at
)
SELECT id, public_id, org_id, src_namespace_id, dst_namespace_id, action, created_by, created_at
FROM space_grants;
SELECT setval(
  pg_get_serial_sequence('namespace_grants', 'id'),
  COALESCE((SELECT MAX(id) FROM namespace_grants), 1),
  true
);
CREATE UNIQUE INDEX uk_namespace_grants_public_id ON namespace_grants(public_id);
CREATE UNIQUE INDEX uk_namespace_grants_src_dst_action
  ON namespace_grants(src_namespace_id, dst_namespace_id, action);
CREATE INDEX idx_namespace_grants_src ON namespace_grants(src_namespace_id);
CREATE INDEX idx_namespace_grants_dst ON namespace_grants(dst_namespace_id);

-- Tighten backfilled namespace_id columns and restore the foreign keys that
-- previously pointed at knowledge_spaces. Sentinel namespace_id = 0 tables
-- (role_bindings, jobs, outbox_events, uploads, quotas, logs) stay FK-free.
ALTER TABLE role_bindings ALTER COLUMN namespace_id SET DEFAULT 0, ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE resource_acl ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE policy_rules ALTER COLUMN namespace_id SET DEFAULT 0, ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE api_key_scopes ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE jobs ALTER COLUMN namespace_id SET DEFAULT 0, ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE outbox_events ALTER COLUMN namespace_id SET DEFAULT 0, ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE documents ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE document_versions ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE document_nodes ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE evidences ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE sources ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE source_versions ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE sync_records ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE excel_sheets ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE passages ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE chunks ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE qa_pairs ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE uploads ALTER COLUMN namespace_id SET DEFAULT 0, ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE entities ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE entity_aliases ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE relations ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE facts ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE events ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE resolution_candidates ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE entity_merges ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE entity_splits ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE knowledge_graphs ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE extraction_runs ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE candidates ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE review_tasks ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE publish_records ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE api_call_logs ALTER COLUMN namespace_id SET DEFAULT 0, ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE api_quotas ALTER COLUMN namespace_id SET DEFAULT 0, ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE processing_profiles ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE pipeline_runs ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE pipeline_steps ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE tag_groups ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE tags ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE lexicon_entries ALTER COLUMN namespace_id SET NOT NULL;

ALTER TABLE documents
  ADD CONSTRAINT fk_documents_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE document_versions
  ADD CONSTRAINT fk_document_versions_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE document_nodes
  ADD CONSTRAINT fk_document_nodes_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE evidences
  ADD CONSTRAINT fk_evidences_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE sources
  ADD CONSTRAINT fk_sources_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE source_versions
  ADD CONSTRAINT fk_source_versions_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE sync_records
  ADD CONSTRAINT fk_sync_records_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE excel_sheets
  ADD CONSTRAINT fk_excel_sheets_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE passages
  ADD CONSTRAINT fk_passages_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE chunks
  ADD CONSTRAINT fk_chunks_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE qa_pairs
  ADD CONSTRAINT fk_qa_pairs_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE entities
  ADD CONSTRAINT fk_entities_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE entity_aliases
  ADD CONSTRAINT fk_entity_aliases_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE relations
  ADD CONSTRAINT fk_relations_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE facts
  ADD CONSTRAINT fk_facts_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE events
  ADD CONSTRAINT fk_events_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE resolution_candidates
  ADD CONSTRAINT fk_resolution_candidates_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE entity_merges
  ADD CONSTRAINT fk_entity_merges_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE entity_splits
  ADD CONSTRAINT fk_entity_splits_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE knowledge_graphs
  ADD CONSTRAINT fk_knowledge_graphs_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE extraction_runs
  ADD CONSTRAINT fk_extraction_runs_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE candidates
  ADD CONSTRAINT fk_candidates_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE review_tasks
  ADD CONSTRAINT fk_review_tasks_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE publish_records
  ADD CONSTRAINT fk_publish_records_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE processing_profiles
  ADD CONSTRAINT fk_processing_profiles_namespace FOREIGN KEY (namespace_id) REFERENCES namespaces(id);

-- Replace uniqueness and lookup indexes that were keyed by the old columns.
CREATE UNIQUE INDEX uk_role_bindings_namespace
  ON role_bindings(subject_type, subject_id, role_id, namespace_id);
CREATE INDEX idx_role_bindings_namespace_lookup
  ON role_bindings(subject_type, subject_id, namespace_id);
CREATE UNIQUE INDEX uk_api_key_scopes_namespace
  ON api_key_scopes(key_id, namespace_id, action);
CREATE UNIQUE INDEX uk_document_nodes_namespace_parent_name
  ON document_nodes(namespace_id, coalesce(parent_id, 0), name) WHERE deleted_at IS NULL;
CREATE INDEX idx_document_nodes_namespace_parent
  ON document_nodes(namespace_id, parent_id, sort) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX uk_evidences_namespace_locator
  ON evidences(namespace_id, document_version_id, block_id, evidence_type)
  WHERE document_version_id IS NOT NULL AND block_id <> '';
CREATE UNIQUE INDEX uk_sources_namespace_name
  ON sources(namespace_id, name) WHERE status <> 'deleted';
CREATE UNIQUE INDEX uk_entities_namespace_class_name
  ON entities(namespace_id, class_id, normalized_name) WHERE merged_into IS NULL;
CREATE INDEX idx_entities_namespace_block
  ON entities(namespace_id, class_id, normalized_name);
CREATE UNIQUE INDEX uk_entity_aliases_namespace_alias
  ON entity_aliases(namespace_id, normalized_alias);
CREATE UNIQUE INDEX uk_resolution_candidates_namespace_pair
  ON resolution_candidates(namespace_id, entity_a, entity_b);
CREATE UNIQUE INDEX uk_knowledge_graphs_namespace ON knowledge_graphs(namespace_id);
CREATE UNIQUE INDEX uk_processing_profiles_namespace_version
  ON processing_profiles(namespace_id, name, version);
CREATE UNIQUE INDEX uk_processing_profiles_namespace_default
  ON processing_profiles(namespace_id, content_kind)
  WHERE is_default AND status = 'active';
CREATE UNIQUE INDEX uk_api_quotas_namespace_scope
  ON api_quotas(org_id, namespace_id, period);

ALTER TABLE chat_sessions ALTER COLUMN namespace_ids SET NOT NULL;
ALTER TABLE chat_sessions
  ADD CONSTRAINT ck_chat_sessions_namespaces CHECK (cardinality(namespace_ids) > 0);

-- Remove every legacy workspace/space structure. Dropping a column also drops
-- its dependent constraints and indexes; dropping the legacy tables removes
-- their indexes, checks and foreign keys.
ALTER TABLE audit_logs DROP COLUMN space_id;
ALTER TABLE role_bindings DROP COLUMN space_id;
ALTER TABLE resource_acl DROP COLUMN space_id;
ALTER TABLE policy_rules DROP COLUMN space_id;
ALTER TABLE api_key_scopes DROP COLUMN space_id;
ALTER TABLE jobs DROP COLUMN space_id;
ALTER TABLE outbox_events DROP COLUMN space_id;
ALTER TABLE documents DROP COLUMN space_id;
ALTER TABLE document_versions DROP COLUMN space_id;
ALTER TABLE document_nodes DROP COLUMN space_id;
ALTER TABLE evidences DROP COLUMN space_id;
ALTER TABLE sources DROP COLUMN space_id;
ALTER TABLE source_versions DROP COLUMN space_id;
ALTER TABLE sync_records DROP COLUMN space_id;
ALTER TABLE excel_sheets DROP COLUMN space_id;
ALTER TABLE passages DROP COLUMN space_id;
ALTER TABLE chunks DROP COLUMN space_id;
ALTER TABLE qa_pairs DROP COLUMN space_id;
ALTER TABLE uploads DROP COLUMN space_id;
ALTER TABLE entities DROP COLUMN space_id;
ALTER TABLE entity_aliases DROP COLUMN space_id;
ALTER TABLE relations DROP COLUMN space_id;
ALTER TABLE facts DROP COLUMN space_id;
ALTER TABLE events DROP COLUMN space_id;
ALTER TABLE resolution_candidates DROP COLUMN space_id;
ALTER TABLE entity_merges DROP COLUMN space_id;
ALTER TABLE entity_splits DROP COLUMN space_id;
ALTER TABLE knowledge_graphs DROP COLUMN space_id;
ALTER TABLE extraction_runs DROP COLUMN space_id;
ALTER TABLE candidates DROP COLUMN space_id;
ALTER TABLE review_tasks DROP COLUMN space_id;
ALTER TABLE publish_records DROP COLUMN space_id;
ALTER TABLE api_call_logs DROP COLUMN space_id;
ALTER TABLE api_quotas DROP COLUMN space_id;
ALTER TABLE processing_profiles DROP COLUMN space_id;
ALTER TABLE pipeline_runs DROP COLUMN space_id;
ALTER TABLE pipeline_steps DROP COLUMN space_id;
ALTER TABLE chat_sessions DROP COLUMN space_ids;

DROP TABLE space_grants;
DROP TABLE knowledge_spaces;
DROP TABLE knowledge_workspaces;
