-- Namespace is the only isolation boundary: remove cross-namespace grants,
-- company-wide namespace visibility, multi-namespace sessions and bind
-- projects to a single namespace.

DROP TABLE IF EXISTS namespace_grants;

ALTER TABLE namespaces DROP CONSTRAINT IF EXISTS ck_namespaces_public_scope;
DROP INDEX IF EXISTS idx_namespaces_org_scope;
ALTER TABLE namespaces DROP COLUMN public_scope;

ALTER TABLE chat_sessions DROP CONSTRAINT IF EXISTS ck_chat_sessions_namespaces;
ALTER TABLE chat_sessions ADD COLUMN namespace_id bigint;
UPDATE chat_sessions SET namespace_id = namespace_ids[1] WHERE namespace_id IS NULL;
ALTER TABLE chat_sessions ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE chat_sessions
  ADD CONSTRAINT fk_chat_sessions_namespace
  FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE chat_sessions DROP COLUMN namespace_ids;
CREATE INDEX idx_chat_sessions_namespace
  ON chat_sessions(namespace_id);

ALTER TABLE chat_projects ADD COLUMN namespace_id bigint;
UPDATE chat_projects p
SET namespace_id = (
  SELECT min(s.namespace_id) FROM chat_sessions s WHERE s.project_id = p.id
)
WHERE namespace_id IS NULL;
UPDATE chat_projects p
SET namespace_id = (
  SELECT min(n.id) FROM namespaces n WHERE n.org_id = p.org_id
)
WHERE namespace_id IS NULL;
DELETE FROM chat_projects WHERE namespace_id IS NULL;
ALTER TABLE chat_projects ALTER COLUMN namespace_id SET NOT NULL;
ALTER TABLE chat_projects
  ADD CONSTRAINT fk_chat_projects_namespace
  FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
CREATE INDEX idx_chat_projects_namespace
  ON chat_projects(namespace_id);
