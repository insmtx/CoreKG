CREATE TABLE storage_files (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  owner_kind varchar(16) NOT NULL,
  owner_key varchar(128) NOT NULL,
  purpose varchar(64) NOT NULL,
  filename varchar(512) NOT NULL,
  mime_type varchar(255) NOT NULL,
  media_kind varchar(16) NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 varchar(64) NOT NULL,
  storage_uri text NOT NULL,
  sensitivity varchar(16) NOT NULL DEFAULT 'internal',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  retention_class varchar(32) NOT NULL DEFAULT 'generic_file',
  expires_at timestamptz,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_storage_files_owner_kind CHECK (owner_kind IN ('platform', 'plugin')),
  CONSTRAINT ck_storage_files_media_kind CHECK (media_kind IN ('text', 'table', 'image', 'audio', 'video', 'archive', 'other')),
  CONSTRAINT ck_storage_files_sensitivity CHECK (sensitivity IN ('public', 'internal', 'confidential', 'restricted')),
  CONSTRAINT ck_storage_files_status CHECK (status IN ('active', 'deleted', 'expired'))
);
CREATE UNIQUE INDEX uk_storage_files_public_id ON storage_files(public_id);
CREATE INDEX idx_storage_files_namespace_status ON storage_files(namespace_id, status);
CREATE INDEX idx_storage_files_owner ON storage_files(namespace_id, owner_kind, owner_key, status);

CREATE TABLE media_derivatives (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  file_id bigint NOT NULL REFERENCES storage_files(id),
  derivative_kind varchar(32) NOT NULL,
  storage_uri text NOT NULL,
  mime_type varchar(255),
  size_bytes bigint NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_media_derivatives_kind CHECK (derivative_kind IN ('thumbnail', 'transcode', 'preview', 'ocr_text', 'other')),
  CONSTRAINT ck_media_derivatives_status CHECK (status IN ('active', 'archived', 'expired', 'deleted'))
);
CREATE UNIQUE INDEX uk_media_derivatives_public_id ON media_derivatives(public_id);
CREATE INDEX idx_media_derivatives_file_status ON media_derivatives(file_id, status);
CREATE INDEX idx_media_derivatives_namespace_status ON media_derivatives(namespace_id, status);

CREATE TABLE catalog_assets (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  asset_type varchar(32) NOT NULL,
  owner_module varchar(64) NOT NULL,
  owner_key varchar(128) NOT NULL,
  display_name varchar(255),
  description text,
  sensitivity varchar(16) NOT NULL DEFAULT 'internal',
  retention_class varchar(32) NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_catalog_assets_type CHECK (asset_type IN ('document', 'external_table', 'plugin_collection', 'file_bundle', 'corpus', 'memory_space', 'query_source', 'saved_query_result')),
  CONSTRAINT ck_catalog_assets_sensitivity CHECK (sensitivity IN ('public', 'internal', 'confidential', 'restricted')),
  CONSTRAINT ck_catalog_assets_status CHECK (status IN ('active', 'archived', 'deleted'))
);
CREATE UNIQUE INDEX uk_catalog_assets_public_id ON catalog_assets(public_id);
CREATE UNIQUE INDEX uk_catalog_assets_active_key
  ON catalog_assets(org_id, namespace_id, asset_type, owner_module, owner_key) WHERE status = 'active';
CREATE INDEX idx_catalog_assets_namespace_status ON catalog_assets(namespace_id, status);
CREATE INDEX idx_catalog_assets_org_type_status ON catalog_assets(org_id, asset_type, status);

CREATE TABLE catalog_lineage_edges (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  from_asset_id bigint NOT NULL REFERENCES catalog_assets(id),
  to_asset_id bigint NOT NULL REFERENCES catalog_assets(id),
  relation varchar(32) NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor_type varchar(16),
  actor_id bigint,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_catalog_lineage_relation CHECK (relation IN ('derived_from', 'extracted_from', 'indexed_from', 'queried_from', 'saved_from', 'references')),
  CONSTRAINT ck_catalog_lineage_status CHECK (status IN ('active', 'archived', 'deleted')),
  CONSTRAINT ck_catalog_lineage_no_self CHECK (from_asset_id <> to_asset_id)
);
CREATE UNIQUE INDEX uk_catalog_lineage_edges_public_id ON catalog_lineage_edges(public_id);
CREATE INDEX idx_catalog_lineage_edges_namespace_status ON catalog_lineage_edges(namespace_id, status);
CREATE INDEX idx_catalog_lineage_edges_from_status ON catalog_lineage_edges(from_asset_id, status);
CREATE INDEX idx_catalog_lineage_edges_to_status ON catalog_lineage_edges(to_asset_id, status);

CREATE TABLE retention_policies (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL DEFAULT 0,
  data_class varchar(32) NOT NULL,
  retain_days integer NOT NULL CHECK (retain_days > 0),
  delete_mode varchar(16) NOT NULL DEFAULT 'soft_then_purge',
  version integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_retention_policies_data_class CHECK (data_class IN ('generic_file', 'document', 'memory_episodic', 'memory_semantic', 'memory_procedural', 'memory_summary', 'memory_shared', 'query_record', 'audit', 'plugin_file', 'plugin_record', 'media_derivative', 'saved_query_result')),
  CONSTRAINT ck_retention_policies_delete_mode CHECK (delete_mode IN ('soft_then_purge', 'tombstone_only')),
  CONSTRAINT ck_retention_policies_status CHECK (status IN ('active', 'archived', 'deleted'))
);
CREATE UNIQUE INDEX uk_retention_policies_public_id ON retention_policies(public_id);
CREATE UNIQUE INDEX uk_retention_policies_active_key
  ON retention_policies(org_id, namespace_id, data_class) WHERE status = 'active';
CREATE INDEX idx_retention_policies_namespace_status ON retention_policies(namespace_id, status);
