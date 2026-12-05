-- QA knowledge bases: one row per question/answer, optional child rows for
-- alternative phrasings. Managed by the document module with the space as the
-- permission boundary.

CREATE TABLE qa_pairs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  parent_id bigint REFERENCES qa_pairs(id) ON DELETE CASCADE,
  question text NOT NULL,
  answer text NOT NULL DEFAULT '',
  source_from varchar(32) NOT NULL DEFAULT 'manul_import',
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_qa_pairs_status CHECK (status IN ('active', 'disabled'))
);
CREATE UNIQUE INDEX uk_qa_pairs_public_id ON qa_pairs(public_id);
CREATE INDEX idx_qa_pairs_space_status ON qa_pairs(space_id, status);
CREATE INDEX idx_qa_pairs_parent ON qa_pairs(parent_id);
