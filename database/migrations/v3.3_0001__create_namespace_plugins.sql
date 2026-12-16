CREATE TABLE namespace_plugins (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  plugin_key varchar(128) NOT NULL,
  plugin_version varchar(64) NOT NULL,
  enabled boolean NOT NULL DEFAULT TRUE,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  config_hash varchar(64) NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_namespace_plugins_status CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX uk_namespace_plugins_public_id ON namespace_plugins(public_id);
CREATE UNIQUE INDEX uk_namespace_plugins_namespace_key
  ON namespace_plugins(namespace_id, plugin_key);
CREATE INDEX idx_namespace_plugins_namespace_status
  ON namespace_plugins(namespace_id, status);
