-- V3 knowledge graph: ontology, entities, relations, facts, events.
-- Forward only. Applied once; checksum drift fails startup.

-- Ontology lives outside a space: platform/industry rows are global (org_id null),
-- customer rows belong to one org and still have no space_id.
CREATE TABLE ontologies (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  layer varchar(16) NOT NULL,
  org_id bigint REFERENCES organizations(id),
  name varchar(64) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ontologies_layer CHECK (layer IN ('platform', 'industry', 'customer')),
  CONSTRAINT ck_ontologies_scope CHECK (
    (layer IN ('platform', 'industry') AND org_id IS NULL) OR
    (layer = 'customer' AND org_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX uk_ontologies_public_id ON ontologies(public_id);
CREATE UNIQUE INDEX uk_ontologies_scope_name
  ON ontologies(layer, org_id, name, version) NULLS NOT DISTINCT;

CREATE TABLE ontology_classes (
  id bigserial PRIMARY KEY,
  ontology_id bigint NOT NULL REFERENCES ontologies(id),
  parent_id bigint REFERENCES ontology_classes(id),
  name varchar(64) NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_ontology_classes_name ON ontology_classes(ontology_id, name);
CREATE INDEX idx_ontology_classes_parent ON ontology_classes(parent_id);

CREATE TABLE ontology_properties (
  id bigserial PRIMARY KEY,
  class_id bigint NOT NULL REFERENCES ontology_classes(id),
  name varchar(64) NOT NULL,
  type varchar(16) NOT NULL,
  required boolean NOT NULL DEFAULT false,
  enum_values jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ontology_properties_type CHECK (type IN ('string', 'number', 'time', 'bool'))
);
CREATE UNIQUE INDEX uk_ontology_properties_name ON ontology_properties(class_id, name);

-- null subject/object class means "any class".
CREATE TABLE ontology_relations (
  id bigserial PRIMARY KEY,
  ontology_id bigint NOT NULL REFERENCES ontologies(id),
  name varchar(64) NOT NULL,
  subject_class_id bigint REFERENCES ontology_classes(id),
  object_class_id bigint REFERENCES ontology_classes(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_ontology_relations_name ON ontology_relations(ontology_id, name);

CREATE TABLE ontology_rules (
  id bigserial PRIMARY KEY,
  ontology_id bigint NOT NULL REFERENCES ontologies(id),
  expr text NOT NULL,
  severity varchar(16) NOT NULL DEFAULT 'error',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_ontology_rules_severity CHECK (severity IN ('error', 'warning'))
);

CREATE TABLE entities (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  class_id bigint NOT NULL REFERENCES ontology_classes(id),
  canonical_name text NOT NULL,
  normalized_name text NOT NULL,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  visibility varchar(16) NOT NULL DEFAULT 'space',
  merged_into bigint REFERENCES entities(id),
  version integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  confidence numeric(4, 3),
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_entities_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_entities_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_entities_public_id ON entities(public_id);
CREATE UNIQUE INDEX uk_entities_space_class_name
  ON entities(space_id, class_id, normalized_name) WHERE merged_into IS NULL;
CREATE INDEX idx_entities_space_status ON entities(space_id, status);
CREATE INDEX idx_entities_org_status ON entities(org_id, status);

CREATE TABLE entity_aliases (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  entity_id bigint NOT NULL REFERENCES entities(id),
  alias text NOT NULL,
  normalized_alias text NOT NULL,
  source varchar(32) NOT NULL DEFAULT 'extraction',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uk_entity_aliases_public_id ON entity_aliases(public_id);
CREATE UNIQUE INDEX uk_entity_aliases_space_alias ON entity_aliases(space_id, normalized_alias);
CREATE INDEX idx_entity_aliases_entity ON entity_aliases(entity_id);

CREATE TABLE relations (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  subject_id bigint NOT NULL REFERENCES entities(id),
  relation_type_id bigint NOT NULL REFERENCES ontology_relations(id),
  object_id bigint NOT NULL REFERENCES entities(id),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  confidence numeric(4, 3),
  visibility varchar(16) NOT NULL DEFAULT 'space',
  version integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_relations_valid CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT ck_relations_distinct CHECK (subject_id <> object_id),
  CONSTRAINT ck_relations_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_relations_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_relations_public_id ON relations(public_id);
CREATE INDEX idx_relations_space_subject ON relations(space_id, subject_id, status);
CREATE INDEX idx_relations_space_object ON relations(space_id, object_id, status);
CREATE INDEX idx_relations_validity ON relations(space_id, subject_id, valid_from, valid_to);
CREATE INDEX idx_relations_space_status ON relations(space_id, status);

CREATE TABLE facts (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  subject_id bigint NOT NULL REFERENCES entities(id),
  predicate varchar(64) NOT NULL,
  object_type varchar(16) NOT NULL,
  object_value text NOT NULL,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  confidence numeric(4, 3),
  visibility varchar(16) NOT NULL DEFAULT 'space',
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_facts_object_type CHECK (object_type IN ('string', 'number', 'time', 'bool')),
  CONSTRAINT ck_facts_valid CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT ck_facts_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_facts_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_facts_public_id ON facts(public_id);
CREATE INDEX idx_facts_space_subject_predicate
  ON facts(space_id, subject_id, predicate, valid_from, valid_to);
CREATE INDEX idx_facts_space_status ON facts(space_id, status);

CREATE TABLE fact_values (
  fact_id bigint PRIMARY KEY REFERENCES facts(id) ON DELETE CASCADE,
  value_type varchar(16) NOT NULL,
  text_value text,
  number_value numeric,
  time_value timestamptz,
  bool_value boolean,
  CONSTRAINT ck_fact_values_type CHECK (value_type IN ('string', 'number', 'time', 'bool')),
  CONSTRAINT ck_fact_values_exactly_one CHECK (
    (value_type = 'string' AND text_value IS NOT NULL
      AND number_value IS NULL AND time_value IS NULL AND bool_value IS NULL) OR
    (value_type = 'number' AND number_value IS NOT NULL
      AND text_value IS NULL AND time_value IS NULL AND bool_value IS NULL) OR
    (value_type = 'time' AND time_value IS NOT NULL
      AND text_value IS NULL AND number_value IS NULL AND bool_value IS NULL) OR
    (value_type = 'bool' AND bool_value IS NOT NULL
      AND text_value IS NULL AND number_value IS NULL AND time_value IS NULL)
  )
);

CREATE TABLE events (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  event_type varchar(64) NOT NULL,
  subject_id bigint NOT NULL REFERENCES entities(id),
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  confidence numeric(4, 3),
  visibility varchar(16) NOT NULL DEFAULT 'space',
  status varchar(16) NOT NULL DEFAULT 'proposed',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_events_visibility CHECK (visibility IN ('space', 'restricted')),
  CONSTRAINT ck_events_status CHECK (status IN (
    'proposed', 'reviewing', 'verified', 'published', 'rejected', 'conflicted', 'deprecated'
  ))
);
CREATE UNIQUE INDEX uk_events_public_id ON events(public_id);
CREATE INDEX idx_events_space_subject_time ON events(space_id, subject_id, occurred_at);
CREATE INDEX idx_events_space_status ON events(space_id, status);

-- Minimal platform ontology. Real industry/customer ontologies arrive later.
INSERT INTO ontologies (public_id, layer, name, version)
VALUES ('ont000000001', 'platform', 'core', 1);

WITH o AS (SELECT id FROM ontologies WHERE layer = 'platform' AND name = 'core' AND version = 1)
INSERT INTO ontology_classes (ontology_id, name, description)
SELECT o.id, v.name, '' FROM o, (VALUES
  ('Person'), ('Organization'), ('Location'), ('Product'), ('Event')
) AS v(name);

WITH o AS (SELECT id FROM ontologies WHERE layer = 'platform' AND name = 'core' AND version = 1)
INSERT INTO ontology_properties (class_id, name, type, required)
SELECT c.id, v.name, v.type, v.required
FROM o
JOIN ontology_classes c ON c.ontology_id = o.id AND c.name IN ('Person', 'Organization', 'Product')
CROSS JOIN (VALUES
  ('name', 'string', TRUE), ('description', 'string', FALSE)
) AS v(name, type, required);

WITH o AS (SELECT id FROM ontologies WHERE layer = 'platform' AND name = 'core' AND version = 1)
INSERT INTO ontology_relations (ontology_id, name, subject_class_id, object_class_id)
SELECT o.id, v.name, s.id, t.id
FROM o
CROSS JOIN (VALUES
  ('EMPLOYED_BY', 'Person', 'Organization'),
  ('MEMBER_OF', 'Person', 'Organization'),
  ('OWNS', 'Organization', 'Product'),
  ('LOCATED_IN', NULL, 'Location'),
  ('RELATED_TO', NULL, NULL)
) AS v(name, subject_class, object_class)
LEFT JOIN ontology_classes s ON s.ontology_id = o.id AND s.name = v.subject_class
LEFT JOIN ontology_classes t ON t.ontology_id = o.id AND t.name = v.object_class;
