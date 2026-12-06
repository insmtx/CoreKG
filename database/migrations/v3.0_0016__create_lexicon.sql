-- Query-time vocabulary: synonym groups and industry terms replace or expand
-- words before retrieval. Synonym children point at their root through
-- parent_id; industry terms are always roots with a description.

CREATE TABLE lexicon_entries (
  id          bigserial PRIMARY KEY,
  public_id   varchar(16) NOT NULL,
  org_id      bigint NOT NULL REFERENCES organizations(id),
  kind        varchar(16) NOT NULL,
  word        varchar(64) NOT NULL,
  description varchar(255) NOT NULL DEFAULT '',
  parent_id   bigint REFERENCES lexicon_entries(id) ON DELETE CASCADE,
  status      varchar(16) NOT NULL DEFAULT 'active',
  created_by  bigint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_lexicon_kind CHECK (kind IN ('synonym', 'major')),
  CONSTRAINT ck_lexicon_status CHECK (status IN ('active', 'deleted'))
);

CREATE UNIQUE INDEX uk_lexicon_public_id ON lexicon_entries(public_id);
CREATE UNIQUE INDEX uk_lexicon_word
  ON lexicon_entries(org_id, kind, lower(word))
  WHERE status = 'active';
CREATE INDEX idx_lexicon_org_kind
  ON lexicon_entries(org_id, kind, status, updated_at DESC, id DESC);
CREATE INDEX idx_lexicon_parent ON lexicon_entries(parent_id);
