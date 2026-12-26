-- V3.6 stage 0: ontology families, immutable published versions, logical keys,
-- effective ontology versions (EOV) and append-only graph binding history.
-- Forward only. Applied once; checksum drift fails startup.
-- Expand (tables/columns) -> backfill -> constraints/triggers at the end.

CREATE TABLE ontology_families (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  layer varchar(16) NOT NULL,
  org_id bigint REFERENCES organizations(id),
  name varchar(64) NOT NULL,
  description text NOT NULL DEFAULT '',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ontology_families_layer CHECK (layer IN ('platform', 'industry', 'customer')),
  CONSTRAINT ck_ontology_families_scope CHECK (
    (layer IN ('platform', 'industry') AND org_id IS NULL) OR
    (layer = 'customer' AND org_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX uk_ontology_families_public_id ON ontology_families(public_id);
CREATE UNIQUE INDEX uk_ontology_families_scope_name
  ON ontology_families(layer, org_id, name) NULLS NOT DISTINCT;

-- EOV: immutable resolved snapshot for one graph at one point in time.
CREATE TABLE ontology_effective_versions (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  namespace_id bigint NOT NULL REFERENCES namespaces(id),
  graph_id bigint NOT NULL REFERENCES knowledge_graphs(id),
  content_hash varchar(64) NOT NULL,
  resolved_view jsonb NOT NULL,
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_ontology_effective_versions_public_id
  ON ontology_effective_versions(public_id);
CREATE INDEX idx_ontology_effective_versions_graph
  ON ontology_effective_versions(graph_id, created_at);
CREATE INDEX idx_ontology_effective_versions_namespace
  ON ontology_effective_versions(namespace_id, graph_id);

-- Locked member references. Insert-time eligibility is trigger-enforced;
-- historical references stay valid when the target version is archived.
CREATE TABLE ontology_effective_version_members (
  effective_version_id bigint NOT NULL REFERENCES ontology_effective_versions(id),
  ontology_version_id bigint NOT NULL REFERENCES ontologies(id),
  PRIMARY KEY (effective_version_id, ontology_version_id)
);
CREATE INDEX idx_ontology_effective_version_members_version
  ON ontology_effective_version_members(ontology_version_id);

CREATE TABLE graph_ontology_binding_events (
  id bigserial PRIMARY KEY,
  graph_id bigint NOT NULL REFERENCES knowledge_graphs(id),
  from_effective_version_id bigint REFERENCES ontology_effective_versions(id),
  to_effective_version_id bigint NOT NULL REFERENCES ontology_effective_versions(id),
  change_kind varchar(16) NOT NULL,
  actor_id bigint REFERENCES users(id),
  impact jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_graph_ontology_binding_events_kind CHECK (
    change_kind IN ('initial', 'local_change', 'upgrade', 'rollback')
  )
);
CREATE INDEX idx_graph_ontology_binding_events_graph
  ON graph_ontology_binding_events(graph_id, created_at);

ALTER TABLE knowledge_graphs ADD COLUMN ontology_binding_id bigint;
ALTER TABLE knowledge_graphs
  ADD CONSTRAINT fk_knowledge_graphs_ontology_binding
  FOREIGN KEY (ontology_binding_id) REFERENCES ontology_effective_versions(id);

-- ontologies rows become family member versions; version already exists.
ALTER TABLE ontologies ADD COLUMN ontology_family_id bigint;
ALTER TABLE ontologies
  ADD CONSTRAINT fk_ontologies_family
  FOREIGN KEY (ontology_family_id) REFERENCES ontology_families(id);
-- Parent links reference families only, never version rows.
ALTER TABLE ontologies ADD COLUMN parent_family_id bigint;
ALTER TABLE ontologies
  ADD CONSTRAINT fk_ontologies_parent_family
  FOREIGN KEY (parent_family_id) REFERENCES ontology_families(id);
ALTER TABLE ontologies ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE ontologies ADD COLUMN published_at timestamptz;
ALTER TABLE ontologies ADD COLUMN created_by bigint REFERENCES users(id);

ALTER TABLE ontology_classes ADD COLUMN class_key varchar(64);
ALTER TABLE ontology_properties ADD COLUMN property_key varchar(64);
ALTER TABLE ontology_properties ADD COLUMN is_identifier boolean NOT NULL DEFAULT FALSE;
ALTER TABLE ontology_relations ADD COLUMN relation_key varchar(64);
ALTER TABLE ontology_relations ADD COLUMN match_weight numeric(4, 3) NOT NULL DEFAULT 1.000;
ALTER TABLE ontology_relations ADD COLUMN excludes_matching boolean NOT NULL DEFAULT FALSE;
-- Legacy expr text stays untouched; new rules use expr_json (schema_version).
ALTER TABLE ontology_rules ADD COLUMN expr_json jsonb;

ALTER TABLE entities ADD COLUMN effective_ontology_version_id bigint;
ALTER TABLE entities
  ADD CONSTRAINT fk_entities_effective_ontology_version
  FOREIGN KEY (effective_ontology_version_id) REFERENCES ontology_effective_versions(id);
ALTER TABLE entities ADD COLUMN class_key varchar(64);

ALTER TABLE relations ADD COLUMN effective_ontology_version_id bigint;
ALTER TABLE relations
  ADD CONSTRAINT fk_relations_effective_ontology_version
  FOREIGN KEY (effective_ontology_version_id) REFERENCES ontology_effective_versions(id);
ALTER TABLE relations ADD COLUMN relation_key varchar(64);

ALTER TABLE facts ADD COLUMN effective_ontology_version_id bigint;
ALTER TABLE facts
  ADD CONSTRAINT fk_facts_effective_ontology_version
  FOREIGN KEY (effective_ontology_version_id) REFERENCES ontology_effective_versions(id);
ALTER TABLE facts ADD COLUMN property_key varchar(64);
ALTER TABLE facts ADD COLUMN property_id bigint;
ALTER TABLE facts
  ADD CONSTRAINT fk_facts_property
  FOREIGN KEY (property_id) REFERENCES ontology_properties(id);

ALTER TABLE events ADD COLUMN effective_ontology_version_id bigint;
ALTER TABLE events
  ADD CONSTRAINT fk_events_effective_ontology_version
  FOREIGN KEY (effective_ontology_version_id) REFERENCES ontology_effective_versions(id);

ALTER TABLE candidates ADD COLUMN effective_ontology_version_id bigint;
ALTER TABLE candidates
  ADD CONSTRAINT fk_candidates_effective_ontology_version
  FOREIGN KEY (effective_ontology_version_id) REFERENCES ontology_effective_versions(id);

ALTER TABLE extraction_runs ADD COLUMN effective_ontology_version_id bigint;
ALTER TABLE extraction_runs
  ADD CONSTRAINT fk_extraction_runs_effective_ontology_version
  FOREIGN KEY (effective_ontology_version_id) REFERENCES ontology_effective_versions(id);

CREATE INDEX idx_entities_effective_ontology_version
  ON entities(effective_ontology_version_id) WHERE effective_ontology_version_id IS NOT NULL;
CREATE INDEX idx_relations_effective_ontology_version
  ON relations(effective_ontology_version_id) WHERE effective_ontology_version_id IS NOT NULL;
CREATE INDEX idx_facts_effective_ontology_version
  ON facts(effective_ontology_version_id) WHERE effective_ontology_version_id IS NOT NULL;
CREATE INDEX idx_events_effective_ontology_version
  ON events(effective_ontology_version_id) WHERE effective_ontology_version_id IS NOT NULL;
CREATE INDEX idx_candidates_effective_ontology_version
  ON candidates(effective_ontology_version_id) WHERE effective_ontology_version_id IS NOT NULL;
CREATE INDEX idx_extraction_runs_effective_ontology_version
  ON extraction_runs(effective_ontology_version_id) WHERE effective_ontology_version_id IS NOT NULL;

-- Backfill: one family per legacy (layer, org_id, name) group.
WITH numbered AS (
  SELECT layer, org_id, name,
         row_number() OVER (ORDER BY layer, org_id NULLS FIRST, name) AS rn
  FROM (SELECT DISTINCT layer, org_id, name FROM ontologies) groups
)
INSERT INTO ontology_families (public_id, layer, org_id, name)
SELECT 'fam' || lpad(rn::text, 9, '0'), layer, org_id, name FROM numbered;

UPDATE ontologies o
SET ontology_family_id = f.id
FROM ontology_families f
WHERE f.layer = o.layer
  AND f.org_id IS NOT DISTINCT FROM o.org_id
  AND f.name = o.name;

UPDATE ontology_classes SET class_key = lower(name) WHERE class_key IS NULL;
UPDATE ontology_properties SET property_key = lower(name) WHERE property_key IS NULL;
UPDATE ontology_relations SET relation_key = lower(name) WHERE relation_key IS NULL;

-- The minimal platform ontology becomes the first published version of its family.
UPDATE ontologies SET status = 'published', published_at = now()
WHERE layer = 'platform' AND name = 'core' AND status = 'active';

-- Example industry seed for multi-customer reuse acceptance.
INSERT INTO ontology_families (public_id, layer, name, description)
VALUES ('fam900000001', 'industry', 'finance', 'Example industry ontology for multi-customer reuse.');

WITH f AS (SELECT id FROM ontology_families WHERE public_id = 'fam900000001')
INSERT INTO ontologies (public_id, layer, name, version, status, ontology_family_id, description, published_at)
SELECT 'ont900000001', 'industry', 'finance', 1, 'published', f.id, 'Example industry seed.', now()
FROM f;

WITH o AS (SELECT id FROM ontologies WHERE public_id = 'ont900000001')
INSERT INTO ontology_classes (ontology_id, name, class_key)
SELECT o.id, v.name, v.key
FROM o, (VALUES ('Bank', 'bank'), ('BankAccount', 'bank_account')) AS v(name, key);

WITH o AS (SELECT id FROM ontologies WHERE public_id = 'ont900000001')
INSERT INTO ontology_properties (class_id, name, property_key, type, required, is_identifier)
SELECT c.id, v.name, v.name, v.type, v.required, v.identifier
FROM o
JOIN ontology_classes c ON c.ontology_id = o.id
JOIN (VALUES
  ('Bank', 'name', 'string', TRUE, FALSE),
  ('BankAccount', 'name', 'string', TRUE, FALSE),
  ('BankAccount', 'number', 'string', TRUE, TRUE)
) AS v(class_name, name, type, required, identifier) ON v.class_name = c.name;

WITH o AS (SELECT id FROM ontologies WHERE public_id = 'ont900000001')
INSERT INTO ontology_relations (ontology_id, name, relation_key, subject_class_id, object_class_id)
SELECT o.id, v.name, lower(v.name), s.id, t.id
FROM o
CROSS JOIN (VALUES
  ('ISSUES', 'Bank', 'BankAccount'),
  ('MANAGES', 'Bank', 'BankAccount')
) AS v(name, subject_class, object_class)
LEFT JOIN ontology_classes s ON s.ontology_id = o.id AND s.name = v.subject_class
LEFT JOIN ontology_classes t ON t.ontology_id = o.id AND t.name = v.object_class;

-- Logical key backfill from current ontology names; unmatched rows stay NULL (legacy).
UPDATE entities e
SET class_key = lower(c.name)
FROM ontology_classes c
WHERE c.id = e.class_id AND e.class_key IS NULL;

UPDATE relations r
SET relation_key = lower(tr.name)
FROM ontology_relations tr
WHERE tr.id = r.relation_type_id AND r.relation_key IS NULL;

UPDATE facts f
SET property_key = lower(p.name), property_id = p.id
FROM entities e, ontology_properties p
WHERE e.id = f.subject_id
  AND p.class_id = e.class_id
  AND p.name = f.predicate
  AND f.property_id IS NULL;

-- Entity status normalization: published -> active; merged_into set -> merged.
-- Expand the status enum first so the backfill values are accepted.
ALTER TABLE entities DROP CONSTRAINT ck_entities_status;
ALTER TABLE entities ADD CONSTRAINT ck_entities_status CHECK (status IN (
  'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated',
  'active', 'merged'
));
UPDATE entities SET status = 'active' WHERE status = 'published';
UPDATE entities SET status = 'merged' WHERE merged_into IS NOT NULL;

-- Constraints (after backfill).
ALTER TABLE ontologies
  ADD CONSTRAINT ck_ontologies_status CHECK (status IN ('draft', 'active', 'published', 'archived'));
CREATE UNIQUE INDEX uk_ontologies_family_published
  ON ontologies(ontology_family_id) WHERE status = 'published';
CREATE UNIQUE INDEX uk_ontology_classes_key
  ON ontology_classes(ontology_id, class_key) WHERE class_key IS NOT NULL;
CREATE UNIQUE INDEX uk_ontology_properties_key
  ON ontology_properties(class_id, property_key) WHERE property_key IS NOT NULL;
CREATE UNIQUE INDEX uk_ontology_relations_key
  ON ontology_relations(ontology_id, relation_key) WHERE relation_key IS NOT NULL;

ALTER TABLE entities
  ADD CONSTRAINT ck_entities_merged CHECK ((status = 'merged') = (merged_into IS NOT NULL));

-- Triggers last, so backfill above is not guarded by them.

-- Published/archived versions are permanently immutable. The only allowed
-- mutations are the lifecycle transitions draft -> published (promotion, may
-- set published_at) and published -> archived (status only); content columns
-- must not change during a transition. Draft/active rows stay editable.
CREATE FUNCTION guard_ontology_version_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('published', 'archived') THEN
      RAISE EXCEPTION 'ontology version % is immutable after publish and cannot be deleted', OLD.id;
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status = 'published') OR
            (OLD.status = 'published' AND NEW.status = 'archived')) THEN
      RAISE EXCEPTION 'invalid ontology status transition % -> %', OLD.status, NEW.status;
    END IF;
    IF NEW.public_id IS DISTINCT FROM OLD.public_id
       OR NEW.layer IS DISTINCT FROM OLD.layer
       OR NEW.org_id IS DISTINCT FROM OLD.org_id
       OR NEW.name IS DISTINCT FROM OLD.name
       OR NEW.version IS DISTINCT FROM OLD.version
       OR NEW.ontology_family_id IS DISTINCT FROM OLD.ontology_family_id
       OR NEW.parent_family_id IS DISTINCT FROM OLD.parent_family_id
       OR NEW.description IS DISTINCT FROM OLD.description
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'ontology version % content cannot change during a status transition', OLD.id;
    END IF;
    IF OLD.status = 'published' AND NEW.published_at IS DISTINCT FROM OLD.published_at THEN
      RAISE EXCEPTION 'ontology version % published_at is immutable', OLD.id;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status IN ('published', 'archived') THEN
    RAISE EXCEPTION 'ontology version % is immutable after publish', OLD.id;
  END IF;

  IF NEW.public_id IS DISTINCT FROM OLD.public_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.layer IS DISTINCT FROM OLD.layer THEN
    RAISE EXCEPTION 'ontology identity columns are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ontologies_version_guard
  BEFORE UPDATE OR DELETE ON ontologies
  FOR EACH ROW EXECUTE FUNCTION guard_ontology_version_mutation();

-- Child rows of published/archived versions can never be inserted, changed or
-- deleted; logical keys are immutable once set, even on drafts.
CREATE FUNCTION guard_ontology_child_mutation() RETURNS trigger AS $$
DECLARE
  version_id bigint;
  parent_status varchar(16);
BEGIN
  -- Check BOTH sides of an UPDATE: re-parenting out of a published/archived
  -- version mutates immutable content just like re-parenting into one.
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    IF TG_TABLE_NAME = 'ontology_properties' THEN
      SELECT c.ontology_id INTO version_id
      FROM ontology_classes c
      WHERE c.id = OLD.class_id;
    ELSE
      version_id := OLD.ontology_id;
    END IF;
    SELECT status INTO parent_status FROM ontologies WHERE id = version_id;
    IF parent_status IN ('published', 'archived') THEN
      RAISE EXCEPTION 'ontology version % is immutable after publish; % rows cannot change',
        version_id, TG_TABLE_NAME;
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF TG_TABLE_NAME = 'ontology_properties' THEN
      SELECT c.ontology_id INTO version_id
      FROM ontology_classes c
      WHERE c.id = NEW.class_id;
    ELSE
      version_id := NEW.ontology_id;
    END IF;
    SELECT status INTO parent_status FROM ontologies WHERE id = version_id;
    IF parent_status IN ('published', 'archived') THEN
      RAISE EXCEPTION 'ontology version % is immutable after publish; % rows cannot change',
        version_id, TG_TABLE_NAME;
    END IF;
  END IF;
  -- Nested IFs: record field access must only run for the matching table
  -- (the planner may reorder AND quals in a single expression).
  IF TG_OP = 'UPDATE' THEN
    IF TG_TABLE_NAME = 'ontology_classes' THEN
      IF OLD.class_key IS NOT NULL AND NEW.class_key IS DISTINCT FROM OLD.class_key THEN
        RAISE EXCEPTION 'class_key is immutable';
      END IF;
    ELSIF TG_TABLE_NAME = 'ontology_properties' THEN
      IF OLD.property_key IS NOT NULL AND NEW.property_key IS DISTINCT FROM OLD.property_key THEN
        RAISE EXCEPTION 'property_key is immutable';
      END IF;
    ELSIF TG_TABLE_NAME = 'ontology_relations' THEN
      IF OLD.relation_key IS NOT NULL AND NEW.relation_key IS DISTINCT FROM OLD.relation_key THEN
        RAISE EXCEPTION 'relation_key is immutable';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ontology_classes_guard
  BEFORE INSERT OR UPDATE OR DELETE ON ontology_classes
  FOR EACH ROW EXECUTE FUNCTION guard_ontology_child_mutation();
CREATE TRIGGER trg_ontology_properties_guard
  BEFORE INSERT OR UPDATE OR DELETE ON ontology_properties
  FOR EACH ROW EXECUTE FUNCTION guard_ontology_child_mutation();
CREATE TRIGGER trg_ontology_relations_guard
  BEFORE INSERT OR UPDATE OR DELETE ON ontology_relations
  FOR EACH ROW EXECUTE FUNCTION guard_ontology_child_mutation();
CREATE TRIGGER trg_ontology_rules_guard
  BEFORE INSERT OR UPDATE OR DELETE ON ontology_rules
  FOR EACH ROW EXECUTE FUNCTION guard_ontology_child_mutation();

-- EOV and binding events are append-only.
CREATE FUNCTION guard_append_only_row() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only and cannot be modified or deleted', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ontology_effective_versions_immutable
  BEFORE UPDATE OR DELETE ON ontology_effective_versions
  FOR EACH ROW EXECUTE FUNCTION guard_append_only_row();
CREATE TRIGGER trg_graph_ontology_binding_events_immutable
  BEFORE UPDATE OR DELETE ON graph_ontology_binding_events
  FOR EACH ROW EXECUTE FUNCTION guard_append_only_row();

-- Member eligibility is checked at INSERT only: the target must currently be
-- a published version. Archiving the target later never re-checks or rewrites
-- existing members, so historical EOV references stay resolvable.
CREATE FUNCTION guard_eov_member_insert() RETURNS trigger AS $$
DECLARE
  target_status varchar(16);
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'ontology_effective_version_members rows are immutable';
  END IF;
  SELECT status INTO target_status FROM ontologies WHERE id = NEW.ontology_version_id;
  IF target_status IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION 'effective ontology version member must reference a published version (version %, status %)',
      NEW.ontology_version_id, target_status;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ontology_effective_version_members_guard
  BEFORE INSERT OR UPDATE OR DELETE ON ontology_effective_version_members
  FOR EACH ROW EXECUTE FUNCTION guard_eov_member_insert();
