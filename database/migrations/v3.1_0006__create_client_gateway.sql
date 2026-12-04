-- V3 client gateway: call log, daily quota and fixed-window rate counters.
-- The gateway enforces these only for Bearer API-key calls. Redis can replace
-- api_rate_windows later behind the same repository port.
-- Forward only. Applied once; checksum drift fails startup.

CREATE TABLE api_call_logs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL DEFAULT 0,
  -- No FK: a log line must survive the key being deleted.
  api_key_id bigint NOT NULL,
  method varchar(8) NOT NULL,
  path varchar(256) NOT NULL,
  status integer NOT NULL,
  latency_ms integer NOT NULL,
  trace_id varchar(64) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_api_call_logs_public_id ON api_call_logs(public_id);
CREATE INDEX idx_api_call_logs_org_time ON api_call_logs(org_id, created_at);
CREATE INDEX idx_api_call_logs_key_time ON api_call_logs(api_key_id, created_at);

CREATE TABLE api_quotas (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  -- 0 is the org-wide quota; a positive value scopes the row to one space.
  space_id bigint NOT NULL DEFAULT 0,
  period varchar(16) NOT NULL,
  quota_limit bigint NOT NULL,
  used bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_api_quotas_limit CHECK (quota_limit >= 0),
  CONSTRAINT ck_api_quotas_used CHECK (used >= 0)
);
CREATE UNIQUE INDEX uk_api_quotas_public_id ON api_quotas(public_id);
CREATE UNIQUE INDEX uk_api_quotas_scope ON api_quotas(org_id, space_id, period);
CREATE INDEX idx_api_quotas_space ON api_quotas(space_id, period);

CREATE TABLE api_rate_windows (
  id bigserial PRIMARY KEY,
  org_id bigint NOT NULL,
  api_key_id bigint NOT NULL,
  bucket varchar(16) NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 0,
  CONSTRAINT ck_api_rate_windows_bucket CHECK (bucket IN ('read', 'write', 'batch'))
);
CREATE UNIQUE INDEX uk_api_rate_windows
  ON api_rate_windows(org_id, api_key_id, bucket, window_start);
