-- V3 plugin storage & runtime (design §6.1/§9, implementation plan 3).
-- Forward-only. plugin_services/plugin_service_tokens live in the plugin module,
-- plugin_collections/plugin_records/plugin_storage_quotas in the storage module;
-- both sides stay namespace-scoped so runtime auth can scope every query.

CREATE TABLE plugin_services (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  plugin_key varchar(128) NOT NULL,
  plugin_version varchar(64) NOT NULL,
  endpoint text NOT NULL,
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_plugin_services_status CHECK (status IN ('active', 'disabled'))
);
CREATE UNIQUE INDEX uk_plugin_services_public_id ON plugin_services(public_id);
CREATE UNIQUE INDEX uk_plugin_services_active_key
  ON plugin_services(namespace_id, plugin_key) WHERE status = 'active';
CREATE INDEX idx_plugin_services_namespace_status ON plugin_services(namespace_id, status);

CREATE TABLE plugin_service_tokens (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  service_id bigint NOT NULL REFERENCES plugin_services(id),
  plugin_key varchar(128) NOT NULL,
  token_hash varchar(64) NOT NULL,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_plugin_service_tokens_status CHECK (status IN ('active', 'revoked')),
  CONSTRAINT ck_plugin_service_tokens_revoked CHECK (status = 'active' OR revoked_at IS NOT NULL)
);
CREATE UNIQUE INDEX uk_plugin_service_tokens_public_id ON plugin_service_tokens(public_id);
CREATE UNIQUE INDEX uk_plugin_service_tokens_token_hash ON plugin_service_tokens(token_hash);
CREATE INDEX idx_plugin_service_tokens_namespace_status ON plugin_service_tokens(namespace_id, status);
CREATE INDEX idx_plugin_service_tokens_service_status ON plugin_service_tokens(service_id, status);

CREATE TABLE plugin_collections (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  plugin_key varchar(128) NOT NULL,
  name varchar(64) NOT NULL,
  indexed_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  quota_records integer,
  quota_bytes bigint,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_plugin_collections_status CHECK (status IN ('active', 'deleted')),
  CONSTRAINT ck_plugin_collections_name CHECK (name ~ '^[A-Za-z][A-Za-z0-9_-]{0,63}$'),
  CONSTRAINT ck_plugin_collections_quota_records CHECK (quota_records IS NULL OR quota_records > 0),
  CONSTRAINT ck_plugin_collections_quota_bytes CHECK (quota_bytes IS NULL OR quota_bytes > 0)
);
CREATE UNIQUE INDEX uk_plugin_collections_public_id ON plugin_collections(public_id);
CREATE UNIQUE INDEX uk_plugin_collections_active_key
  ON plugin_collections(namespace_id, plugin_key, name) WHERE status = 'active';
CREATE INDEX idx_plugin_collections_namespace_status ON plugin_collections(namespace_id, status);

CREATE TABLE plugin_records (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  collection_id bigint NOT NULL REFERENCES plugin_collections(id),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_plugin_records_status CHECK (status IN ('active', 'deleted'))
);
CREATE UNIQUE INDEX uk_plugin_records_public_id ON plugin_records(public_id);
CREATE INDEX idx_plugin_records_namespace_status ON plugin_records(namespace_id, status);
CREATE INDEX idx_plugin_records_collection_status ON plugin_records(namespace_id, collection_id, status);
CREATE INDEX idx_plugin_records_data ON plugin_records USING GIN (data jsonb_path_ops);

CREATE TABLE plugin_storage_quotas (
  id bigserial PRIMARY KEY,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  plugin_key varchar(128) NOT NULL,
  max_bytes bigint NOT NULL,
  max_records integer NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_plugin_storage_quotas_status CHECK (status = 'active'),
  CONSTRAINT ck_plugin_storage_quotas_max_bytes CHECK (max_bytes > 0),
  CONSTRAINT ck_plugin_storage_quotas_max_records CHECK (max_records > 0)
);
CREATE UNIQUE INDEX uk_plugin_storage_quotas_key ON plugin_storage_quotas(namespace_id, plugin_key);
CREATE INDEX idx_plugin_storage_quotas_namespace_status ON plugin_storage_quotas(namespace_id, status);
