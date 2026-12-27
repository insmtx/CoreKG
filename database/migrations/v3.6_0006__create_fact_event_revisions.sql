-- V3 fact/event revision history (design §6.3, Task 1.4). Forward-only.
-- Two half-open time axes per revision: effective [valid_from, valid_to) /
-- [occurred_at, infinity) and recorded [recorded_at, superseded_at). The
-- GiST EXCLUDE constraint keeps recorded intervals of one target disjoint;
-- a same-instant supersede leaves an empty [T0, T0) range, which never
-- overlaps. btree_gist supplies the bigint equality operator for EXCLUDE.
--
-- Extension objects live in public while migrations may run with a scoped
-- search_path (integration tests), so make public visible for this transaction.

DO $$
BEGIN
  PERFORM set_config('search_path', current_setting('search_path') || ',public', true);
END $$;

CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public;

-- Current-state rows gain optimistic-lock version and last editor.
ALTER TABLE facts ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE facts ADD COLUMN updated_by bigint REFERENCES users(id);
ALTER TABLE events ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE events ADD COLUMN updated_by bigint REFERENCES users(id);

CREATE TABLE fact_revisions (
  id bigserial PRIMARY KEY,
  fact_id bigint NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
  version integer NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  subject_id bigint NOT NULL REFERENCES entities(id),
  predicate varchar(64) NOT NULL,
  effective_ontology_version_id bigint REFERENCES ontology_effective_versions(id),
  property_key varchar(64),
  property_id bigint,
  object_type varchar(16) NOT NULL,
  object_value text NOT NULL,
  value jsonb NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_to timestamptz,
  recorded_at timestamptz NOT NULL,
  superseded_at timestamptz,
  change_kind varchar(16) NOT NULL,
  changed_by bigint REFERENCES users(id),
  reason text NOT NULL DEFAULT '',
  idempotency_key varchar(128),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_fact_revisions_object_type CHECK (object_type IN ('string', 'number', 'time', 'bool')),
  CONSTRAINT ck_fact_revisions_change_kind CHECK (change_kind IN (
    'publish', 'update', 'deprecate', 'restore', 'conflict_mark'
  )),
  CONSTRAINT ck_fact_revisions_valid CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT ck_fact_revisions_recorded CHECK (superseded_at IS NULL OR superseded_at >= recorded_at),
  CONSTRAINT uq_fact_revisions_version UNIQUE (fact_id, version),
  CONSTRAINT ex_fact_revisions_recorded EXCLUDE USING gist (
    fact_id WITH =,
    tstzrange(recorded_at, COALESCE(superseded_at, 'infinity'::timestamptz), '[)') WITH &&
  )
);
CREATE UNIQUE INDEX uk_fact_revisions_current ON fact_revisions(fact_id) WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX uk_fact_revisions_idempotency
  ON fact_revisions(fact_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_fact_revisions_namespace_target ON fact_revisions(namespace_id, fact_id, version);
CREATE INDEX idx_fact_revisions_subject ON fact_revisions(namespace_id, subject_id, recorded_at);

CREATE TABLE event_revisions (
  id bigserial PRIMARY KEY,
  event_id bigint NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  version integer NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  event_type varchar(64) NOT NULL,
  subject_id bigint NOT NULL REFERENCES entities(id),
  effective_ontology_version_id bigint REFERENCES ontology_effective_versions(id),
  occurred_at timestamptz NOT NULL,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at timestamptz NOT NULL,
  superseded_at timestamptz,
  change_kind varchar(16) NOT NULL,
  changed_by bigint REFERENCES users(id),
  reason text NOT NULL DEFAULT '',
  idempotency_key varchar(128),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_event_revisions_change_kind CHECK (change_kind IN (
    'publish', 'update', 'deprecate', 'restore', 'conflict_mark'
  )),
  CONSTRAINT ck_event_revisions_recorded CHECK (superseded_at IS NULL OR superseded_at >= recorded_at),
  CONSTRAINT uq_event_revisions_version UNIQUE (event_id, version),
  CONSTRAINT ex_event_revisions_recorded EXCLUDE USING gist (
    event_id WITH =,
    tstzrange(recorded_at, COALESCE(superseded_at, 'infinity'::timestamptz), '[)') WITH &&
  )
);
CREATE UNIQUE INDEX uk_event_revisions_current ON event_revisions(event_id) WHERE superseded_at IS NULL;
CREATE UNIQUE INDEX uk_event_revisions_idempotency
  ON event_revisions(event_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX idx_event_revisions_namespace_target ON event_revisions(namespace_id, event_id, version);
CREATE INDEX idx_event_revisions_subject ON event_revisions(namespace_id, subject_id, recorded_at);

-- Backfill the first revision of every existing row (version 1, current
-- cognition). change_kind derives from status; the initial snapshot of a
-- newly created row is always 'publish' (Task 1.4 ruling 3), even while the
-- row itself is still 'proposed'.
INSERT INTO fact_revisions (
  fact_id, version, org_id, namespace_id, subject_id, predicate,
  effective_ontology_version_id, property_key, property_id,
  object_type, object_value, value, valid_from, valid_to,
  recorded_at, superseded_at, change_kind, changed_by, reason
)
SELECT
  f.id, 1, f.org_id, f.namespace_id, f.subject_id, f.predicate,
  f.effective_ontology_version_id, f.property_key, f.property_id,
  f.object_type, f.object_value,
  -- Legacy rows may lack a fact_values row; fall back to the canonical text.
  -- (jsonb_build_object never returns SQL NULL, so coalesce alone would not.)
  CASE WHEN v.fact_id IS NULL
    THEN jsonb_build_object('type', f.object_type, 'value', to_jsonb(f.object_value))
    ELSE jsonb_build_object('type', v.value_type, 'value', CASE v.value_type
      WHEN 'string' THEN to_jsonb(v.text_value)
      WHEN 'number' THEN to_jsonb(v.number_value)
      WHEN 'time' THEN to_jsonb(v.time_value)
      WHEN 'bool' THEN to_jsonb(v.bool_value)
    END)
  END,
  f.valid_from, f.valid_to, f.recorded_at, NULL,
  CASE f.status
    WHEN 'deprecated' THEN 'deprecate'
    WHEN 'conflicted' THEN 'conflict_mark'
    ELSE 'publish'
  END,
  f.created_by, ''
FROM facts f
LEFT JOIN fact_values v ON v.fact_id = f.id;

INSERT INTO event_revisions (
  event_id, version, org_id, namespace_id, event_type, subject_id,
  effective_ontology_version_id, occurred_at, properties,
  recorded_at, superseded_at, change_kind, changed_by, reason
)
SELECT
  ev.id, 1, ev.org_id, ev.namespace_id, ev.event_type, ev.subject_id,
  ev.effective_ontology_version_id, ev.occurred_at, ev.properties,
  ev.recorded_at, NULL,
  CASE ev.status
    WHEN 'deprecated' THEN 'deprecate'
    WHEN 'conflicted' THEN 'conflict_mark'
    ELSE 'publish'
  END,
  ev.created_by, ''
FROM events ev;

-- PATCH writes an 'update' processing record; snapshot/auto/actor/delete/
-- restore columns remain owned by Task 2.5 (v3.6_0010).
ALTER TABLE publish_records DROP CONSTRAINT ck_publish_records_action;
ALTER TABLE publish_records ADD CONSTRAINT ck_publish_records_action
  CHECK (action IN ('publish', 'update', 'deprecate'));
