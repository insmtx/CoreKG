-- Knowledge tags (V2 `forest.*Tag*`): org-wide groups and tags, plus tags
-- attached to documents. Deleting a group cascades its tags and attachments.

CREATE TABLE tag_groups (
  id         bigserial PRIMARY KEY,
  public_id  varchar(16) NOT NULL,
  org_id     bigint NOT NULL REFERENCES organizations(id),
  name       varchar(64) NOT NULL,
  status     varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_tag_groups_status CHECK (status IN ('active', 'deleted'))
);
CREATE UNIQUE INDEX uk_tag_groups_public_id ON tag_groups(public_id);
CREATE UNIQUE INDEX uk_tag_groups_name
  ON tag_groups(org_id, lower(name))
  WHERE status = 'active';

CREATE TABLE tags (
  id         bigserial PRIMARY KEY,
  public_id  varchar(16) NOT NULL,
  org_id     bigint NOT NULL REFERENCES organizations(id),
  group_id   bigint NOT NULL REFERENCES tag_groups(id) ON DELETE CASCADE,
  name       varchar(64) NOT NULL,
  status     varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_tags_status CHECK (status IN ('active', 'deleted'))
);
CREATE UNIQUE INDEX uk_tags_public_id ON tags(public_id);
CREATE UNIQUE INDEX uk_tags_name
  ON tags(org_id, group_id, lower(name))
  WHERE status = 'active';
CREATE INDEX idx_tags_group ON tags(org_id, group_id, status, name);

CREATE TABLE document_tags (
  id          bigserial PRIMARY KEY,
  org_id      bigint NOT NULL REFERENCES organizations(id),
  document_id bigint NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tag_id      bigint NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_document_tags ON document_tags(document_id, tag_id);
CREATE INDEX idx_document_tags_tag ON document_tags(org_id, tag_id, document_id);
