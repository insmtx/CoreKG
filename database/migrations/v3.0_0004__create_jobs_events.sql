-- Durable async jobs and the transactional outbox. Forward-only.
-- jobs and outbox_events deliberately have no foreign keys to org_id/space_id:
-- cleanup must keep working after a space or org is deleted.

CREATE TABLE jobs (
  id               bigserial PRIMARY KEY,
  public_id        varchar(16) NOT NULL,
  org_id           bigint NOT NULL DEFAULT 0,
  space_id         bigint NOT NULL DEFAULT 0,
  queue            varchar(32) NOT NULL,
  job_type         varchar(64) NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           varchar(16) NOT NULL DEFAULT 'pending',
  priority         int NOT NULL DEFAULT 0,
  idempotency_key  varchar(128) NOT NULL DEFAULT '',
  attempts         int NOT NULL DEFAULT 0,
  max_attempts     int NOT NULL DEFAULT 5,
  available_at     timestamptz NOT NULL DEFAULT now(),
  locked_at        timestamptz,
  locked_by        varchar(64) NOT NULL DEFAULT '',
  lease_expires_at timestamptz,
  last_error       text NOT NULL DEFAULT '',
  dead_letter_at   timestamptz,
  cancel_requested boolean NOT NULL DEFAULT FALSE,
  progress         smallint NOT NULL DEFAULT 0,
  trace_id         varchar(64) NOT NULL DEFAULT '',
  created_by       bigint NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  CONSTRAINT ck_jobs_status
    CHECK (status IN ('pending','running','succeeded','failed','retrying','dead_letter','canceled')),
  CONSTRAINT ck_jobs_progress CHECK (progress BETWEEN 0 AND 100),
  CONSTRAINT ck_jobs_attempts CHECK (attempts >= 0 AND max_attempts > 0)
);
CREATE UNIQUE INDEX uk_jobs_public_id ON jobs(public_id);
CREATE UNIQUE INDEX uk_jobs_idempotency
  ON jobs(queue, idempotency_key) WHERE idempotency_key <> '';
CREATE INDEX idx_jobs_claim ON jobs(queue, status, available_at);
CREATE INDEX idx_jobs_space_status ON jobs(space_id, status);

CREATE TABLE outbox_events (
  id                bigserial PRIMARY KEY,
  event_id          varchar(64) NOT NULL,
  event_type        varchar(64) NOT NULL,
  event_version     int NOT NULL DEFAULT 1,
  aggregate_type    varchar(32) NOT NULL,
  aggregate_id      bigint NOT NULL,
  aggregate_version bigint NOT NULL DEFAULT 1,
  org_id            bigint NOT NULL DEFAULT 0,
  space_id          bigint NOT NULL DEFAULT 0,
  payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status            varchar(16) NOT NULL DEFAULT 'pending',
  error             text NOT NULL DEFAULT '',
  attempts          int NOT NULL DEFAULT 0,
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  published_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  trace_id          varchar(64) NOT NULL DEFAULT '',
  -- One publisher claims a row at a time; an expired claim is recoverable.
  locked_by         varchar(64) NOT NULL DEFAULT '',
  locked_until      timestamptz,
  CONSTRAINT ck_outbox_events_status
    CHECK (status IN ('pending','published','dead_letter'))
);
CREATE UNIQUE INDEX uk_outbox_events_event_id ON outbox_events(event_id);
CREATE INDEX idx_outbox_pending ON outbox_events(status, id);
CREATE INDEX idx_outbox_aggregate
  ON outbox_events(aggregate_type, aggregate_id, event_type, aggregate_version);

-- Per-consumer delivery marker. Keyed by event_id, so a failure on one event
-- never skips a later one and a restart cannot re-run a completed handler.
CREATE TABLE event_consumer_inbox (
  consumer     varchar(64) NOT NULL,
  event_id     varchar(64) NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer, event_id)
);
