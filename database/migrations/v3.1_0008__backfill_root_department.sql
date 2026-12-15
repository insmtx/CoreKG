-- V2 created a root department named after the organization when it was set up;
-- V3 bootstrap now does the same, but organizations initialized before that fix
-- have no root department, which leaves the personnel tree (and org roster)
-- empty. Seed the missing root row for those orgs. New databases have no orgs
-- at migration time, so this is a no-op for them and runs once for existing ones.
INSERT INTO departments (public_id, org_id, parent_id, name, sort)
SELECT
  substr(md5('root-department:' || o.id::text), 1, 12),
  o.id,
  NULL,
  o.name,
  1000
FROM organizations o
WHERE NOT EXISTS (
  SELECT 1 FROM departments d
  WHERE d.org_id = o.id AND d.parent_id IS NULL
);
