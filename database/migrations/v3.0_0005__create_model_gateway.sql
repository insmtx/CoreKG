-- Model providers, profiles, call log, monthly usage and quotas. Forward-only.
-- Secret material never lands here: secret_ref names an environment variable.

CREATE TABLE model_providers (
  id         bigserial PRIMARY KEY,
  public_id  varchar(16) NOT NULL,
  org_id     bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  type       varchar(32) NOT NULL DEFAULT 'openai_compatible',
  name       varchar(128) NOT NULL,
  base_url   varchar(512) NOT NULL,
  secret_ref varchar(128) NOT NULL DEFAULT '',
  status     varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_model_providers_type
    CHECK (type IN ('openai_compatible','cohere','jina','custom')),
  CONSTRAINT ck_model_providers_status CHECK (status IN ('active','disabled'))
);
CREATE UNIQUE INDEX uk_model_providers_public_id ON model_providers(public_id);
CREATE UNIQUE INDEX uk_model_providers_org_name ON model_providers(org_id, name);
CREATE INDEX idx_model_providers_org_status ON model_providers(org_id, status);

CREATE TABLE model_profiles (
  id                  bigserial PRIMARY KEY,
  public_id           varchar(16) NOT NULL,
  org_id              bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id         bigint NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
  scene               varchar(16) NOT NULL,
  model               varchar(128) NOT NULL,
  dimensions          int,
  normalization       varchar(16) NOT NULL DEFAULT 'none',
  distance_metric     varchar(16) NOT NULL DEFAULT 'cosine',
  version             int NOT NULL DEFAULT 1,
  price_in_per_1k     numeric(12,6) NOT NULL DEFAULT 0,
  price_out_per_1k    numeric(12,6) NOT NULL DEFAULT 0,
  fallback_profile_id bigint REFERENCES model_profiles(id) ON DELETE SET NULL,
  is_primary          boolean NOT NULL DEFAULT FALSE,
  status              varchar(16) NOT NULL DEFAULT 'active',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_model_profiles_scene
    CHECK (scene IN ('qa','embedding','rerank','extraction')),
  CONSTRAINT ck_model_profiles_status CHECK (status IN ('active','disabled')),
  CONSTRAINT ck_model_profiles_dimensions
    CHECK (scene <> 'embedding' OR (dimensions IS NOT NULL AND dimensions > 0)),
  CONSTRAINT ck_model_profiles_prices
    CHECK (price_in_per_1k >= 0 AND price_out_per_1k >= 0),
  CONSTRAINT ck_model_profiles_fallback CHECK (fallback_profile_id IS NULL OR fallback_profile_id <> id)
);
CREATE UNIQUE INDEX uk_model_profiles_public_id ON model_profiles(public_id);
CREATE UNIQUE INDEX uk_model_profiles_primary
  ON model_profiles(org_id, scene) WHERE is_primary AND status = 'active';
CREATE INDEX idx_model_profiles_scene ON model_profiles(org_id, scene, status);

CREATE TABLE model_calls (
  id         bigserial PRIMARY KEY,
  org_id     bigint NOT NULL,
  profile_id bigint NOT NULL,
  model      varchar(128) NOT NULL DEFAULT '',
  scene      varchar(16) NOT NULL,
  tokens_in  int NOT NULL DEFAULT 0,
  tokens_out int NOT NULL DEFAULT 0,
  latency_ms int NOT NULL DEFAULT 0,
  status     varchar(16) NOT NULL,
  fallback   boolean NOT NULL DEFAULT FALSE,
  error      text NOT NULL DEFAULT '',
  cost       numeric(12,6) NOT NULL DEFAULT 0,
  trace_id   varchar(64) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_model_calls_status CHECK (status IN ('succeeded','failed'))
);
CREATE INDEX idx_model_calls_org_time ON model_calls(org_id, created_at DESC);
CREATE INDEX idx_model_calls_profile_time ON model_calls(profile_id, created_at DESC);

CREATE TABLE model_usage (
  org_id       bigint NOT NULL,
  profile_id   bigint NOT NULL,
  period_start date NOT NULL,
  calls        bigint NOT NULL DEFAULT 0,
  tokens_in    bigint NOT NULL DEFAULT 0,
  tokens_out   bigint NOT NULL DEFAULT 0,
  cost         numeric(14,6) NOT NULL DEFAULT 0,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, profile_id, period_start)
);

CREATE TABLE model_quotas (
  org_id              bigint NOT NULL,
  scene               varchar(16) NOT NULL,
  monthly_tokens      bigint,
  monthly_cost        numeric(14,6),
  requests_per_minute int,
  enabled             boolean NOT NULL DEFAULT TRUE,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, scene),
  CONSTRAINT ck_model_quotas_scene
    CHECK (scene IN ('qa','embedding','rerank','extraction')),
  CONSTRAINT ck_model_quotas_limits CHECK (
    (monthly_tokens IS NULL OR monthly_tokens >= 0) AND
    (monthly_cost IS NULL OR monthly_cost >= 0) AND
    (requests_per_minute IS NULL OR requests_per_minute > 0)
  )
);
