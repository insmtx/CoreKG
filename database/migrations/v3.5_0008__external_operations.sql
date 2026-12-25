-- V3.5 external side-effect ledger. Forward-only.
-- One row per logical external operation; request_hash rejects same-key different requests.

CREATE TABLE external_operations (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL,
  namespace_id bigint NOT NULL,
  pipeline_run_id bigint,
  step_id bigint,
  operation_type varchar(64) NOT NULL,
  operation_key varchar(255) NOT NULL,
  request_hash varchar(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'running',
  result_reference jsonb,
  error text NOT NULL DEFAULT '',
  attempts int NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT ck_external_operations_status
    CHECK (status IN ('running', 'succeeded', 'failed', 'unknown')),
  CONSTRAINT ck_external_operations_attempts CHECK (attempts >= 0)
);
CREATE UNIQUE INDEX uk_external_operations_public_id
  ON external_operations(public_id);
CREATE UNIQUE INDEX uk_external_operations_org_key
  ON external_operations(org_id, operation_key);
CREATE INDEX idx_external_operations_namespace_status
  ON external_operations(namespace_id, status);
CREATE INDEX idx_external_operations_status_lease
  ON external_operations(status, lease_expires_at);
CREATE INDEX idx_external_operations_run_status
  ON external_operations(pipeline_run_id, status);
