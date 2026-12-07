CREATE TABLE uploads (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  space_id bigint NOT NULL DEFAULT 0,
  kind varchar(16) NOT NULL DEFAULT 'attachment',
  purpose varchar(64) NOT NULL DEFAULT '',
  filename varchar(512) NOT NULL,
  mime_type varchar(255) NOT NULL,
  size bigint NOT NULL,
  content_hash varchar(64) NOT NULL,
  storage_uri text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_uploads_kind CHECK (kind IN ('image', 'attachment', 'avatar', 'logo')),
  CONSTRAINT ck_uploads_status CHECK (status IN ('active', 'deleted'))
);
CREATE UNIQUE INDEX uk_uploads_public_id ON uploads(public_id);
CREATE INDEX idx_uploads_space_status ON uploads(space_id, status);
CREATE INDEX idx_uploads_creator ON uploads(org_id, created_by);
