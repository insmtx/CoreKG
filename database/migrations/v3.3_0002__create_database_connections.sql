CREATE TABLE database_connections (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  name varchar(128) NOT NULL,
  driver varchar(16) NOT NULL,
  dsn_ref varchar(64) NOT NULL,
  schema_name varchar(128) NOT NULL DEFAULT '',
  allowed_tables jsonb NOT NULL DEFAULT '[]'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_database_connections_driver CHECK (driver IN ('postgres', 'mysql')),
  CONSTRAINT ck_database_connections_status CHECK (status IN ('active', 'disabled', 'deleted'))
);
CREATE UNIQUE INDEX uk_database_connections_public_id ON database_connections(public_id);
CREATE UNIQUE INDEX uk_database_connections_namespace_name
  ON database_connections(namespace_id, lower(name)) WHERE status <> 'deleted';
CREATE INDEX idx_database_connections_namespace_status
  ON database_connections(namespace_id, status);
