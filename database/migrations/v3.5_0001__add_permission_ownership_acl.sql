-- V3.5 permission ownership and chunk-level ACL columns. Forward-only.
-- Extends ACL subjects with department/company inheritance, adds chunk ACL
-- columns for department/company grants, and adds department ownership to
-- namespaces, documents and audit logs.

ALTER TABLE resource_acl DROP CONSTRAINT ck_resource_acl_subject_type;
ALTER TABLE resource_acl
  ADD CONSTRAINT ck_resource_acl_subject_type
  CHECK (subject_type IN ('user', 'group', 'service_account', 'api_key', 'department', 'company'));

ALTER TABLE role_bindings DROP CONSTRAINT ck_role_bindings_subject_type;
ALTER TABLE role_bindings
  ADD CONSTRAINT ck_role_bindings_subject_type
  CHECK (subject_type IN ('user', 'group', 'service_account', 'api_key', 'department', 'company'));

ALTER TABLE chunks
  ADD COLUMN acl_dept_read bigint[] NOT NULL DEFAULT '{}',
  ADD COLUMN acl_org boolean NOT NULL DEFAULT FALSE;

CREATE INDEX idx_chunks_acl_dept ON chunks USING gin (acl_dept_read);
CREATE INDEX idx_chunks_acl_org ON chunks (namespace_id) WHERE acl_org;

ALTER TABLE namespaces
  ADD COLUMN dept_id bigint,
  ADD CONSTRAINT fk_namespaces_dept FOREIGN KEY (dept_id) REFERENCES departments(id);

ALTER TABLE documents
  ADD COLUMN dept_id bigint,
  ADD CONSTRAINT fk_documents_dept FOREIGN KEY (dept_id) REFERENCES departments(id);

ALTER TABLE audit_logs
  ADD COLUMN dept_id bigint,
  ADD CONSTRAINT fk_audit_logs_dept FOREIGN KEY (dept_id) REFERENCES departments(id);

CREATE INDEX idx_namespaces_dept ON namespaces (dept_id) WHERE dept_id IS NOT NULL;
CREATE INDEX idx_documents_dept ON documents (dept_id) WHERE dept_id IS NOT NULL;
CREATE INDEX idx_audit_dept ON audit_logs (dept_id) WHERE dept_id IS NOT NULL;

-- Backfill existing ownership from the creator's primary department.
UPDATE namespaces n
SET dept_id = (
  SELECT d.id
  FROM employees e
  JOIN employee_departments ed ON ed.employee_id = e.id
  JOIN departments d ON d.id = ed.department_id
  WHERE e.org_id = n.org_id
    AND e.user_id = n.created_by
    AND e.status = 'active'
    AND d.status = 'active'
  ORDER BY ed.is_primary DESC, d.id
  LIMIT 1
)
WHERE n.dept_id IS NULL AND n.created_by > 0;

UPDATE documents d
SET dept_id = n.dept_id
FROM namespaces n
WHERE n.id = d.namespace_id AND d.dept_id IS NULL;
