-- V3.6 task 2.1: ontology management + declarative rule DSL.
-- Forward only. Applied once; checksum drift fails startup.
-- Released migrations v3.6_0002 / v3.6_0007 are not modified.

-- New rules write only expr_json (schema_version DSL); the legacy expr text
-- column stays present but is never read or written again.
ALTER TABLE ontology_rules ALTER COLUMN expr DROP NOT NULL;

-- Class deprecation marker: a deprecated class blocks publish/upgrade while
-- live entities still use its logical key.
ALTER TABLE ontology_classes ADD COLUMN deprecated boolean NOT NULL DEFAULT FALSE;

-- At most one editable draft per family (customer drafts are cloned from the
-- current published version). Legacy graph-local rows have no family and are
-- excluded from the guard.
CREATE UNIQUE INDEX uk_ontologies_family_draft
  ON ontologies(ontology_family_id)
  WHERE status = 'draft' AND ontology_family_id IS NOT NULL;
