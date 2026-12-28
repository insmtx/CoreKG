-- V3.6 stage 0: unified entity operation log (merge/split/revert) with
-- immutable business content and per-object revert projections.
-- Forward only. Applied once; checksum drift fails startup.
-- Lifecycle projections (status/revert columns) are constrained by the
-- operation service in stage 0 task 0.4; enums and idempotency live here.

CREATE TABLE entity_operations (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  operation_type varchar(16) NOT NULL,
  -- No 'failed': a failed original rolls back entirely and leaves no row;
  -- a revert that restores nothing returns an error without a row.
  status varchar(24) NOT NULL DEFAULT 'completed',
  idempotency_key varchar(128) NOT NULL,
  actor_id bigint,
  actor_type varchar(16) NOT NULL DEFAULT 'user',
  reason text NOT NULL DEFAULT '',
  before_snapshot jsonb,
  after_snapshot jsonb,
  reverses_operation_id bigint REFERENCES entity_operations(id),
  retry_of_operation_id bigint REFERENCES entity_operations(id),
  reverted_by_operation_id bigint REFERENCES entity_operations(id),
  revert_status varchar(16) NOT NULL DEFAULT 'pending',
  revert_summary jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_entity_operations_type CHECK (
    operation_type IN ('merge', 'split', 'revert_merge', 'revert_split')
  ),
  CONSTRAINT ck_entity_operations_status CHECK (
    status IN ('completed', 'reverted', 'partially_reverted')
  ),
  CONSTRAINT ck_entity_operations_revert_status CHECK (
    revert_status IN ('pending', 'restored', 'conflict')
  )
);
CREATE UNIQUE INDEX uk_entity_operations_public_id ON entity_operations(public_id);
CREATE UNIQUE INDEX uk_entity_operations_namespace_idempotency
  ON entity_operations(namespace_id, idempotency_key);
CREATE INDEX idx_entity_operations_namespace_status ON entity_operations(namespace_id, status);
CREATE INDEX idx_entity_operations_reverses ON entity_operations(reverses_operation_id);

-- One before/after change row per affected object; org/namespace derive from
-- the operation foreign key. Snapshots and versions are immutable; only
-- revert_status/revert_result are constrained object-level projections.
CREATE TABLE entity_operation_changes (
  id bigserial PRIMARY KEY,
  operation_id bigint NOT NULL REFERENCES entity_operations(id),
  target_type varchar(16) NOT NULL,
  target_id bigint NOT NULL,
  target_public_id varchar(16) NOT NULL,
  change_action varchar(32) NOT NULL,
  before_state jsonb,
  after_state jsonb,
  before_version bigint,
  after_version bigint,
  revert_status varchar(16) NOT NULL DEFAULT 'pending',
  revert_result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_entity_operation_changes_target CHECK (
    target_type IN ('entity', 'relation', 'fact', 'event', 'alias', 'evidence_link')
  ),
  CONSTRAINT ck_entity_operation_changes_revert_status CHECK (
    revert_status IN ('pending', 'restored', 'conflict')
  )
);
CREATE INDEX idx_entity_operation_changes_operation ON entity_operation_changes(operation_id);
