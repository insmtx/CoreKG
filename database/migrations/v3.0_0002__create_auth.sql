-- V3 identity, login and membership. Forward-only.
-- `users` becomes a global identity row; org membership lives in employees +
-- user_identifications. Relaxing NOT NULL loses no data (pre-release schema).

ALTER TABLE users ALTER COLUMN org_id DROP NOT NULL;
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN phone varchar(32);
ALTER TABLE users ADD COLUMN password_hash text;
ALTER TABLE users ADD COLUMN password_changed boolean NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN avatar_url text;
ALTER TABLE users ADD COLUMN bio text;
ALTER TABLE users ADD COLUMN last_login_at timestamptz;
ALTER TABLE users ADD CONSTRAINT ck_users_identifier CHECK (email IS NOT NULL OR phone IS NOT NULL);

CREATE UNIQUE INDEX uk_users_email ON users (lower(email)) WHERE email IS NOT NULL AND status = 'active';
CREATE UNIQUE INDEX uk_users_phone ON users (phone) WHERE phone IS NOT NULL AND status = 'active';

CREATE TABLE user_identifications (
  id bigserial PRIMARY KEY,
  public_id varchar(12) NOT NULL,
  user_id bigint NOT NULL REFERENCES users(id),
  org_id bigint REFERENCES organizations(id),
  subject_type varchar(16) NOT NULL,
  issuer varchar(64) NOT NULL,
  name text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'normal',
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_uin_subject_type CHECK (subject_type IN ('company', 'individual')),
  CONSTRAINT ck_uin_org_scope CHECK (
    (subject_type = 'company' AND org_id IS NOT NULL) OR
    (subject_type = 'individual' AND org_id IS NULL)
  )
);
CREATE UNIQUE INDEX uk_uin_public_id ON user_identifications(public_id);
CREATE UNIQUE INDEX uk_uin_user_org_issuer ON user_identifications(user_id, org_id, issuer)
  WHERE status = 'normal' AND org_id IS NOT NULL;
CREATE UNIQUE INDEX uk_uin_user_issuer_individual ON user_identifications(user_id, issuer)
  WHERE status = 'normal' AND org_id IS NULL;
CREATE INDEX idx_uin_org_status ON user_identifications(org_id, status);
CREATE INDEX idx_uin_user ON user_identifications(user_id);

CREATE TABLE employees (
  id bigserial PRIMARY KEY,
  public_id varchar(12) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  user_id bigint NOT NULL REFERENCES users(id),
  uin_id bigint NOT NULL REFERENCES user_identifications(id),
  sys_role varchar(32) NOT NULL DEFAULT 'sys_employee',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_employees_sys_role CHECK (sys_role IN ('sys_admin', 'sys_employee', 'sys_teacher', 'sys_student')),
  CONSTRAINT ck_employees_status CHECK (status IN ('active', 'disabled'))
);
CREATE UNIQUE INDEX uk_employees_public_id ON employees(public_id);
CREATE UNIQUE INDEX uk_employees_org_user ON employees(org_id, user_id);
CREATE INDEX idx_employees_org_status ON employees(org_id, status);

CREATE TABLE departments (
  id bigserial PRIMARY KEY,
  public_id varchar(12) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  parent_id bigint REFERENCES departments(id),
  name text NOT NULL,
  sort integer NOT NULL DEFAULT 0,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_departments_status CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX uk_departments_public_id ON departments(public_id);
-- COALESCE so two root departments cannot share a name (NULLs are distinct).
CREATE UNIQUE INDEX uk_departments_org_parent_name ON departments(org_id, COALESCE(parent_id, 0), name);
CREATE INDEX idx_departments_org_status ON departments(org_id, status);

CREATE TABLE employee_departments (
  employee_id bigint NOT NULL REFERENCES employees(id),
  department_id bigint NOT NULL REFERENCES departments(id),
  is_primary boolean NOT NULL DEFAULT FALSE,
  PRIMARY KEY (employee_id, department_id)
);
CREATE INDEX idx_employee_departments_department ON employee_departments(department_id);

CREATE TABLE external_identities (
  id bigserial PRIMARY KEY,
  provider varchar(32) NOT NULL,
  external_id text NOT NULL,
  union_id text,
  user_id bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_external_provider_id ON external_identities(provider, external_id);
CREATE INDEX idx_external_user ON external_identities(user_id);

CREATE TABLE jwt_settings (
  id bigserial PRIMARY KEY,
  issuer varchar(64) NOT NULL,
  secret text NOT NULL,
  expire_seconds integer NOT NULL DEFAULT 1728000,
  audience varchar(32) NOT NULL DEFAULT 'user',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_jwt_settings_status CHECK (status IN ('active', 'disabled')),
  CONSTRAINT ck_jwt_settings_audience CHECK (audience = 'user')
);
CREATE UNIQUE INDEX uk_jwt_settings_issuer ON jwt_settings(issuer);

CREATE TABLE login_settings (
  id bigserial PRIMARY KEY,
  public_id varchar(12) NOT NULL,
  domain_name varchar(255) NOT NULL,
  path text,
  env varchar(32),
  is_enable_wechat boolean NOT NULL DEFAULT FALSE,
  is_enable_wechatcom boolean NOT NULL DEFAULT FALSE,
  is_enable_phone boolean NOT NULL DEFAULT FALSE,
  is_enable_email boolean NOT NULL DEFAULT FALSE,
  is_enable_password boolean NOT NULL DEFAULT TRUE,
  title text,
  image_url text,
  app_id text,
  app_id_com text,
  agent_id text,
  allow_register boolean NOT NULL DEFAULT FALSE,
  issuer varchar(64) NOT NULL DEFAULT 'corekg',
  auth_key text,
  login_url text,
  github_client_id text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_login_settings_status CHECK (status IN ('active', 'disabled'))
);
CREATE UNIQUE INDEX uk_login_settings_public_id ON login_settings(public_id);
CREATE UNIQUE INDEX uk_login_settings_domain_path ON login_settings(domain_name, COALESCE(path, ''));
CREATE INDEX idx_login_settings_domain ON login_settings(domain_name);

CREATE TABLE integration_settings (
  id bigserial PRIMARY KEY,
  kind varchar(32) NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_integration_settings_kind CHECK (kind IN ('smtp', 'aliyun_sms')),
  CONSTRAINT ck_integration_settings_status CHECK (status IN ('active', 'disabled'))
);
CREATE UNIQUE INDEX uk_integration_settings_kind ON integration_settings(kind);

CREATE TABLE refresh_tokens (
  id bigserial PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES users(id),
  token_hash varchar(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_refresh_tokens_user ON refresh_tokens(user_id);
CREATE INDEX idx_refresh_tokens_expires ON refresh_tokens(expires_at);

CREATE TABLE verification_codes (
  id bigserial PRIMARY KEY,
  scene varchar(32) NOT NULL,
  channel varchar(16) NOT NULL,
  identifier text NOT NULL,
  code_hash varchar(64) NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_verification_codes_channel CHECK (channel IN ('email', 'phone'))
);
CREATE INDEX idx_verification_codes_lookup
  ON verification_codes(scene, channel, identifier, created_at DESC);

CREATE TABLE auth_attempts (
  "key" varchar(200) PRIMARY KEY,
  "count" integer NOT NULL DEFAULT 0,
  window_start timestamptz NOT NULL
);

CREATE TABLE pending_registrations (
  id bigserial PRIMARY KEY,
  token_hash varchar(64) NOT NULL,
  provider varchar(32) NOT NULL,
  profile jsonb NOT NULL,
  issuer varchar(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_pending_registrations_token ON pending_registrations(token_hash);
CREATE INDEX idx_pending_registrations_expires ON pending_registrations(expires_at);

CREATE TABLE oauth_states (
  id bigserial PRIMARY KEY,
  state_hash varchar(64) NOT NULL,
  provider varchar(32) NOT NULL,
  domain_name varchar(255),
  redirect_uri text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_oauth_states_hash ON oauth_states(state_hash);
CREATE INDEX idx_oauth_states_expires ON oauth_states(expires_at);

CREATE TABLE cli_auth_sessions (
  id bigserial PRIMARY KEY,
  device_code_hash varchar(64) NOT NULL,
  user_code varchar(16) NOT NULL,
  user_id bigint REFERENCES users(id),
  status varchar(16) NOT NULL DEFAULT 'pending',
  api_key_id bigint REFERENCES api_keys(id),
  api_key_plaintext text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_cli_auth_sessions_status CHECK (status IN ('pending', 'approved', 'denied'))
);
CREATE UNIQUE INDEX uk_cli_device_code ON cli_auth_sessions(device_code_hash);
CREATE UNIQUE INDEX uk_cli_user_code ON cli_auth_sessions(user_code);
CREATE INDEX idx_cli_auth_sessions_expires ON cli_auth_sessions(expires_at);

ALTER TABLE api_keys ADD COLUMN uin_id bigint REFERENCES user_identifications(id);
CREATE INDEX idx_api_keys_uin ON api_keys(uin_id);
