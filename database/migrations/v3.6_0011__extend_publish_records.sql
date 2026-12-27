-- V3.6 Task 2.5: publish-record snapshots, restore lineage and review separation.
-- Forward only. Applied once; checksum drift fails startup.
-- Stage 2 keeps automatic publication off: auto defaults false, policy_hash
-- stays null; no publish_policy table/API yet. Legacy records keep null
-- snapshots and null EOV; readers tolerate both.

ALTER TABLE publish_records ADD COLUMN snapshot_before jsonb;
ALTER TABLE publish_records ADD COLUMN snapshot_after jsonb;
ALTER TABLE publish_records ADD COLUMN effective_ontology_version_id bigint
  REFERENCES ontology_effective_versions(id);
ALTER TABLE publish_records ADD COLUMN auto boolean NOT NULL DEFAULT false;
ALTER TABLE publish_records ADD COLUMN actor_type varchar(16) NOT NULL DEFAULT 'user';
ALTER TABLE publish_records ADD CONSTRAINT ck_publish_records_actor_type
  CHECK (actor_type IN ('user', 'api_key', 'system'));
ALTER TABLE publish_records ADD COLUMN policy_hash varchar(64);
ALTER TABLE publish_records ADD COLUMN restored_from bigint REFERENCES publish_records(id);

ALTER TABLE publish_records DROP CONSTRAINT ck_publish_records_action;
ALTER TABLE publish_records ADD CONSTRAINT ck_publish_records_action
  CHECK (action IN ('publish', 'update', 'deprecate', 'delete', 'restore'));

-- History/list keyset: newest records per object in one namespace.
CREATE INDEX idx_publish_records_namespace_target_public
  ON publish_records(namespace_id, target_type, target_public_id, id DESC);

-- Graph-level review separation config (Task 2.5 ruling 2).
ALTER TABLE knowledge_graphs ADD COLUMN prevent_self_review boolean NOT NULL DEFAULT false;
ALTER TABLE knowledge_graphs ADD COLUMN require_reviewer_role varchar(16) NOT NULL DEFAULT 'manager';
ALTER TABLE knowledge_graphs ADD CONSTRAINT ck_knowledge_graphs_reviewer_role
  CHECK (require_reviewer_role IN ('manager', 'owner'));
