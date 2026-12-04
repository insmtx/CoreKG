-- V3 authorization: RBAC + resource ACL. Forward-only.
-- Decision source of truth is PostgreSQL only; ES/graph adapters consume the
-- Visibility contract derived from these tables.

CREATE TABLE roles (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name varchar(64) NOT NULL,
  description varchar(255) NOT NULL DEFAULT '',
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_roles_public_id ON roles(public_id);
CREATE UNIQUE INDEX uk_roles_org_name ON roles(org_id, name);

CREATE TABLE role_permissions (
  id bigserial PRIMARY KEY,
  role_id bigint NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  action varchar(32) NOT NULL,
  resource_type varchar(32) NOT NULL DEFAULT '*',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_role_permissions ON role_permissions(role_id, action, resource_type);

CREATE TABLE role_bindings (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  space_id bigint NOT NULL DEFAULT 0,
  subject_type varchar(16) NOT NULL,
  subject_id bigint NOT NULL,
  role_id bigint NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_role_bindings_subject_type
    CHECK (subject_type IN ('user', 'group', 'service_account', 'api_key'))
);
CREATE UNIQUE INDEX uk_role_bindings_public_id ON role_bindings(public_id);
CREATE UNIQUE INDEX uk_role_bindings
  ON role_bindings(subject_type, subject_id, role_id, space_id);
CREATE INDEX idx_role_bindings_lookup
  ON role_bindings(subject_type, subject_id, space_id);

CREATE TABLE resource_acl (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  space_id bigint NOT NULL,
  resource_type varchar(32) NOT NULL,
  resource_id bigint NOT NULL,
  subject_type varchar(16) NOT NULL,
  subject_id bigint NOT NULL,
  action varchar(32) NOT NULL,
  effect varchar(8) NOT NULL DEFAULT 'allow',
  expires_at timestamptz,
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_resource_acl_subject_type
    CHECK (subject_type IN ('user', 'group', 'service_account', 'api_key')),
  CONSTRAINT ck_resource_acl_effect CHECK (effect IN ('allow', 'deny'))
);
CREATE UNIQUE INDEX uk_resource_acl_public_id ON resource_acl(public_id);
CREATE UNIQUE INDEX uk_resource_acl
  ON resource_acl(resource_type, resource_id, subject_type, subject_id, action);
CREATE INDEX idx_resource_acl_resource
  ON resource_acl(resource_type, resource_id, action);
CREATE INDEX idx_resource_acl_subject
  ON resource_acl(subject_type, subject_id, space_id);

CREATE TABLE policy_rules (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  space_id bigint NOT NULL DEFAULT 0,
  name varchar(64) NOT NULL,
  effect varchar(8) NOT NULL,
  action varchar(32) NOT NULL,
  resource_type varchar(32) NOT NULL DEFAULT '*',
  condition jsonb NOT NULL DEFAULT '{}'::jsonb,
  priority int NOT NULL DEFAULT 0,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_policy_rules_effect CHECK (effect IN ('allow', 'deny')),
  CONSTRAINT ck_policy_rules_status CHECK (status IN ('active', 'disabled'))
);
CREATE UNIQUE INDEX uk_policy_rules_public_id ON policy_rules(public_id);
CREATE INDEX idx_policy_rules_match
  ON policy_rules(org_id, action, resource_type, status);

CREATE TABLE api_key_scopes (
  id bigserial PRIMARY KEY,
  key_id bigint NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  space_id bigint NOT NULL,
  action varchar(32) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_api_key_scopes ON api_key_scopes(key_id, space_id, action);
