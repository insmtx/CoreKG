-- V3.5 database connection level authorization. Forward-only.
-- A connection is usable from a namespace only through an active authorization.
-- This replaces the legacy approval-oriented database_connection_grants table
-- without reusing its semantics.

CREATE TABLE database_connection_authorizations (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  connection_id bigint NOT NULL REFERENCES database_connections(id),
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_database_connection_authorizations_status
    CHECK (status IN ('active', 'disabled', 'revoked'))
);
CREATE UNIQUE INDEX uk_database_connection_authorizations_public_id
  ON database_connection_authorizations(public_id);
CREATE UNIQUE INDEX uk_database_connection_authorizations_connection_namespace
  ON database_connection_authorizations(connection_id, namespace_id);
CREATE INDEX idx_database_connection_authorizations_namespace_status
  ON database_connection_authorizations(namespace_id, status);
CREATE INDEX idx_database_connection_authorizations_connection_status
  ON database_connection_authorizations(connection_id, status);

-- Existing non-deleted connections receive an active owner namespace authorization.
INSERT INTO database_connection_authorizations (
  public_id, org_id, namespace_id, connection_id, status, created_by
)
SELECT
  substr(md5('database-connection-owner:' || c.id::text), 1, 16),
  c.org_id,
  c.namespace_id,
  c.id,
  'active',
  c.created_by
FROM database_connections c
WHERE c.status <> 'deleted';
