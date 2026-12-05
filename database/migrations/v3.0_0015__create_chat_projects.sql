-- Session groups (V2 `forest.*Project`): a per-user folder for chat sessions.
-- Ungrouped sessions keep project_id null; project knowledge bases are derived
-- from the union of the sessions' spaces, so no extra join table is needed.

CREATE TABLE chat_projects (
  id         bigserial PRIMARY KEY,
  public_id  varchar(16) NOT NULL,
  org_id     bigint NOT NULL REFERENCES organizations(id),
  user_id    bigint NOT NULL REFERENCES users(id),
  name       varchar(255) NOT NULL,
  status     varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_chat_projects_status CHECK (status IN ('active', 'deleted'))
);
CREATE UNIQUE INDEX uk_chat_projects_public_id ON chat_projects(public_id);
CREATE INDEX idx_chat_projects_owner
  ON chat_projects(org_id, user_id, status, updated_at DESC, id DESC);

ALTER TABLE chat_sessions
  ADD COLUMN project_id bigint REFERENCES chat_projects(id) ON DELETE SET NULL;
CREATE INDEX idx_chat_sessions_project
  ON chat_sessions(org_id, user_id, project_id, status, updated_at DESC, id DESC);
