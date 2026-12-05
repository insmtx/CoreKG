-- V2 knowledge-base visibility scope: company = every org member can read,
-- custom = only users with a space role binding. Existing spaces default to
-- custom because their readers were already limited to bindings.

ALTER TABLE knowledge_spaces
  ADD COLUMN public_scope varchar(16) NOT NULL DEFAULT 'custom',
  ADD CONSTRAINT ck_spaces_public_scope CHECK (public_scope IN ('company', 'custom'));

CREATE INDEX idx_spaces_org_scope ON knowledge_spaces(org_id, public_scope, status);
