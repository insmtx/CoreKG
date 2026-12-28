-- V3.6 Task 2.4: candidate governance — editing, validation errors, publication
-- mapping. Forward only. Applied once; checksum drift fails startup.
-- `effective_ontology_version_id` already exists on candidates (v3.6_0002).
-- candidate_edits / candidate_publications carry no org_id/namespace_id columns:
-- both derive org/namespace through the parent candidates FK (schema rule for
-- child tables), and are append-only (UPDATE/DELETE blocked by triggers,
-- mirroring the operation-log guards in v3.6_0004).

ALTER TABLE candidates ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE candidates ADD CONSTRAINT ck_candidates_version CHECK (version >= 1);
ALTER TABLE candidates ADD COLUMN edited_by bigint REFERENCES users(id);
ALTER TABLE candidates ADD COLUMN edited_at timestamptz;
ALTER TABLE candidates ADD COLUMN validation_errors jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Status machine: proposed/under_review/conflicted/published/rejected.
-- Legacy accepted/merged both mean "published into the graph".
UPDATE candidates SET status = 'published' WHERE status IN ('accepted', 'merged');
ALTER TABLE candidates DROP CONSTRAINT ck_candidates_status;
ALTER TABLE candidates ADD CONSTRAINT ck_candidates_status CHECK (status IN (
  'proposed', 'under_review', 'conflicted', 'published', 'rejected'
));

CREATE TABLE candidate_edits (
  id bigserial PRIMARY KEY,
  candidate_id bigint NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  version integer NOT NULL,
  payload jsonb NOT NULL,
  reason text NOT NULL DEFAULT '',
  edited_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_candidate_edits_version ON candidate_edits(candidate_id, version);
CREATE INDEX idx_candidate_edits_candidate_created ON candidate_edits(candidate_id, created_at);

CREATE TABLE candidate_publications (
  id bigserial PRIMARY KEY,
  candidate_id bigint NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  target_type varchar(16) NOT NULL,
  target_id bigint NOT NULL,
  target_public_id varchar(16) NOT NULL,
  link_kind varchar(16) NOT NULL,
  -- Nullable: merge/split identity mappings carry no publish record.
  publish_record_id bigint REFERENCES publish_records(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_candidate_publications_target CHECK (target_type IN (
    'entity', 'relation', 'fact', 'event'
  )),
  CONSTRAINT ck_candidate_publications_link CHECK (link_kind IN (
    'created', 'merged_into', 'split_into', 'updated'
  ))
);
CREATE UNIQUE INDEX uk_candidate_publications_target
  ON candidate_publications(candidate_id, target_type, target_id, link_kind);
CREATE INDEX idx_candidate_publications_target ON candidate_publications(target_type, target_id);
CREATE INDEX idx_candidate_publications_record ON candidate_publications(publish_record_id);

CREATE FUNCTION guard_candidate_edit_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'candidate_edits rows are append-only and cannot be deleted';
  END IF;
  RAISE EXCEPTION 'candidate_edits rows are append-only and cannot be updated';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_candidate_edits_guard
  BEFORE UPDATE OR DELETE ON candidate_edits
  FOR EACH ROW EXECUTE FUNCTION guard_candidate_edit_mutation();

CREATE FUNCTION guard_candidate_publication_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'candidate_publications rows are append-only and cannot be deleted';
  END IF;
  RAISE EXCEPTION 'candidate_publications rows are append-only and cannot be updated';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_candidate_publications_guard
  BEFORE UPDATE OR DELETE ON candidate_publications
  FOR EACH ROW EXECUTE FUNCTION guard_candidate_publication_mutation();
