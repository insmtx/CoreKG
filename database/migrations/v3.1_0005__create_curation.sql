-- Review queue and publish audit for candidate knowledge. Forward only.

CREATE TABLE review_tasks (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  candidate_id bigint NOT NULL REFERENCES candidates(id) ON DELETE CASCADE,
  priority integer NOT NULL DEFAULT 0,
  assignee bigint REFERENCES users(id),
  status varchar(16) NOT NULL DEFAULT 'open',
  decision varchar(16),
  reason text NOT NULL DEFAULT '',
  decided_by bigint REFERENCES users(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_review_tasks_status CHECK (status IN ('open', 'decided')),
  CONSTRAINT ck_review_tasks_decision CHECK (
    decision IS NULL OR decision IN ('approved', 'rejected', 'conflicted')
  )
);
CREATE UNIQUE INDEX uk_review_tasks_public_id ON review_tasks(public_id);
CREATE UNIQUE INDEX uk_review_tasks_candidate ON review_tasks(candidate_id);
CREATE INDEX idx_review_tasks_space_status ON review_tasks(space_id, status);

CREATE TABLE publish_records (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  target_type varchar(16) NOT NULL,
  target_id bigint NOT NULL,
  target_public_id varchar(16) NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  action varchar(16) NOT NULL,
  published_by bigint REFERENCES users(id),
  evidence_ids bigint[] NOT NULL DEFAULT '{}',
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_publish_records_target
    CHECK (target_type IN ('entity', 'relation', 'fact', 'event')),
  CONSTRAINT ck_publish_records_action CHECK (action IN ('publish', 'deprecate'))
);
CREATE UNIQUE INDEX uk_publish_records_public_id ON publish_records(public_id);
CREATE INDEX idx_publish_records_space_target
  ON publish_records(space_id, target_type, target_id);
CREATE INDEX idx_publish_records_space_action ON publish_records(space_id, action);
