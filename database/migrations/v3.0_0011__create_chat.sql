-- Chat sessions, messages, feedback and favorites. Forward-only.
-- Sessions may span several spaces, so the space scope lives in space_ids;
-- messages derive space through the session parent. Permission is always
-- recomputed per retrieval, never cached on the message.

CREATE TABLE chat_sessions (
  id          bigserial PRIMARY KEY,
  public_id   varchar(16) NOT NULL,
  org_id      bigint NOT NULL REFERENCES organizations(id),
  user_id     bigint NOT NULL REFERENCES users(id),
  space_ids   bigint[] NOT NULL,
  mode        varchar(32) NOT NULL DEFAULT 'forest',
  title       varchar(255) NOT NULL DEFAULT '',
  status      varchar(16) NOT NULL DEFAULT 'active',
  created_by  bigint NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_chat_sessions_mode
    CHECK (mode IN ('forest', 'forest_agent', 'graph', 'direct', 'excel', 'agent')),
  CONSTRAINT ck_chat_sessions_status CHECK (status IN ('active', 'deleted')),
  CONSTRAINT ck_chat_sessions_spaces CHECK (cardinality(space_ids) > 0)
);
CREATE UNIQUE INDEX uk_chat_sessions_public_id ON chat_sessions(public_id);
CREATE INDEX idx_chat_sessions_owner
  ON chat_sessions(org_id, user_id, status, updated_at DESC, id DESC);

CREATE TABLE chat_messages (
  id               bigserial PRIMARY KEY,
  public_id        varchar(16) NOT NULL,
  org_id           bigint NOT NULL REFERENCES organizations(id),
  session_id       bigint NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role             varchar(16) NOT NULL,
  content          text NOT NULL DEFAULT '',
  status           varchar(16) NOT NULL DEFAULT 'completed',
  mode             varchar(32) NOT NULL DEFAULT 'forest',
  model_profile_id bigint,
  citations        jsonb NOT NULL DEFAULT '[]'::jsonb,
  degraded         text[] NOT NULL DEFAULT '{}',
  tokens_in        integer NOT NULL DEFAULT 0,
  tokens_out       integer NOT NULL DEFAULT 0,
  error            text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_chat_messages_role CHECK (role IN ('user', 'assistant', 'system')),
  CONSTRAINT ck_chat_messages_status
    CHECK (status IN ('streaming', 'completed', 'aborted', 'failed')),
  CONSTRAINT ck_chat_messages_tokens CHECK (tokens_in >= 0 AND tokens_out >= 0)
);
CREATE UNIQUE INDEX uk_chat_messages_public_id ON chat_messages(public_id);
CREATE INDEX idx_chat_messages_session ON chat_messages(session_id, id);

CREATE TABLE chat_feedback (
  id         bigserial PRIMARY KEY,
  public_id  varchar(16) NOT NULL,
  org_id     bigint NOT NULL REFERENCES organizations(id),
  message_id bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id    bigint NOT NULL REFERENCES users(id),
  rating     varchar(16) NOT NULL,
  comment    text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_chat_feedback_rating CHECK (rating IN ('like', 'dislike'))
);
CREATE UNIQUE INDEX uk_chat_feedback_public_id ON chat_feedback(public_id);
CREATE UNIQUE INDEX uk_chat_feedback_message_user ON chat_feedback(message_id, user_id);

CREATE TABLE chat_favorites (
  id         bigserial PRIMARY KEY,
  public_id  varchar(16) NOT NULL,
  org_id     bigint NOT NULL REFERENCES organizations(id),
  message_id bigint NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id    bigint NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_chat_favorites_public_id ON chat_favorites(public_id);
CREATE UNIQUE INDEX uk_chat_favorites_message_user ON chat_favorites(message_id, user_id);
CREATE INDEX idx_chat_favorites_owner ON chat_favorites(org_id, user_id, created_at DESC);
