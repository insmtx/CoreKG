-- V3 core identity and tenancy. New project: no V2 columns and no data mapping.

CREATE TABLE organizations (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  name text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_organizations_public_id ON organizations(public_id);

CREATE TABLE users (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  email text NOT NULL,
  display_name text,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_users_public_id ON users(public_id);
CREATE UNIQUE INDEX uk_users_org_email ON users(org_id, email) WHERE status = 'active';
CREATE INDEX idx_users_org_status ON users(org_id, status);

CREATE TABLE api_keys (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  key_prefix varchar(16) NOT NULL,
  key_hash varchar(64) NOT NULL,
  created_by bigint REFERENCES users(id),
  status varchar(16) NOT NULL DEFAULT 'active',
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_api_keys_public_id ON api_keys(public_id);
CREATE UNIQUE INDEX uk_api_keys_hash ON api_keys(key_hash);
CREATE INDEX idx_api_keys_org_status ON api_keys(org_id, status);

CREATE TABLE knowledge_workspaces (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_workspaces_public_id ON knowledge_workspaces(public_id);
CREATE UNIQUE INDEX uk_workspaces_org_name ON knowledge_workspaces(org_id, name);
CREATE INDEX idx_workspaces_org_status ON knowledge_workspaces(org_id, status);

CREATE TABLE knowledge_spaces (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  workspace_id bigint NOT NULL REFERENCES knowledge_workspaces(id),
  name text NOT NULL,
  type varchar(16) NOT NULL DEFAULT 'team',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_spaces_type CHECK (type IN ('team', 'personal', 'company')),
  CONSTRAINT ck_spaces_status CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX uk_spaces_public_id ON knowledge_spaces(public_id);
CREATE UNIQUE INDEX uk_spaces_ws_name ON knowledge_spaces(workspace_id, name);
CREATE INDEX idx_spaces_workspace_status ON knowledge_spaces(workspace_id, status);
CREATE INDEX idx_spaces_org_status ON knowledge_spaces(org_id, status);

CREATE TABLE space_grants (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  src_space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  dst_space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  action varchar(32) NOT NULL,
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_space_grants_distinct CHECK (src_space_id <> dst_space_id)
);
CREATE UNIQUE INDEX uk_grants_public_id ON space_grants(public_id);
CREATE UNIQUE INDEX uk_grants_src_dst_action ON space_grants(src_space_id, dst_space_id, action);

-- Append-only. Destructive business writes and their audit row share a transaction.
CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint,
  actor_id bigint,
  action varchar(64) NOT NULL,
  resource_type varchar(32) NOT NULL,
  resource_id bigint,
  "before" jsonb,
  "after" jsonb,
  decision jsonb,
  trace_id varchar(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_org_created ON audit_logs(org_id, created_at);
CREATE INDEX idx_audit_resource ON audit_logs(resource_type, resource_id);
