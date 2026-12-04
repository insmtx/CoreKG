-- Entity resolution: candidate pairs, append-only merge and split audits.
-- Forward only. Applied once; checksum drift fails startup.

-- The blocking join also looks at merged rows, which the partial unique index
-- on entities does not cover.
CREATE INDEX idx_entities_name_block ON entities(space_id, class_id, normalized_name);

CREATE TABLE resolution_candidates (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  entity_a bigint NOT NULL REFERENCES entities(id),
  entity_b bigint NOT NULL REFERENCES entities(id),
  score numeric(4, 3) NOT NULL,
  method varchar(32) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_resolution_candidates_order CHECK (entity_a < entity_b),
  CONSTRAINT ck_resolution_candidates_score CHECK (score >= 0 AND score <= 1),
  CONSTRAINT ck_resolution_candidates_status CHECK (status IN ('proposed', 'accepted', 'rejected'))
);
CREATE UNIQUE INDEX uk_resolution_candidates_public_id ON resolution_candidates(public_id);
CREATE UNIQUE INDEX uk_resolution_candidates_pair
  ON resolution_candidates(space_id, entity_a, entity_b);
CREATE INDEX idx_resolution_candidates_space_status
  ON resolution_candidates(space_id, status);

CREATE TABLE entity_merges (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  canonical_id bigint NOT NULL REFERENCES entities(id),
  merged_id bigint NOT NULL REFERENCES entities(id),
  merged_by bigint NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_entity_merges_distinct CHECK (canonical_id <> merged_id)
);
CREATE UNIQUE INDEX uk_entity_merges_public_id ON entity_merges(public_id);
CREATE UNIQUE INDEX uk_entity_merges_merged ON entity_merges(merged_id);
CREATE INDEX idx_entity_merges_space_status ON entity_merges(space_id, created_at);

CREATE TABLE entity_splits (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  source_entity_id bigint NOT NULL REFERENCES entities(id),
  split_ids bigint[] NOT NULL,
  operator bigint NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_entity_splits_nonempty CHECK (cardinality(split_ids) > 0)
);
CREATE UNIQUE INDEX uk_entity_splits_public_id ON entity_splits(public_id);
CREATE INDEX idx_entity_splits_space_time ON entity_splits(space_id, created_at);
