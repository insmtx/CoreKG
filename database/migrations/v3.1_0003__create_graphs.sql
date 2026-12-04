-- Graph views over the semantic model: one graph owns one space.
-- Forward only. Applied once; checksum drift fails startup.

ALTER TABLE knowledge_spaces DROP CONSTRAINT ck_spaces_type;
ALTER TABLE knowledge_spaces ADD CONSTRAINT ck_spaces_type
  CHECK (type IN ('team', 'personal', 'company', 'graph'));

CREATE TABLE knowledge_graphs (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  ontology_id bigint NOT NULL REFERENCES ontologies(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status varchar(16) NOT NULL DEFAULT 'draft',
  created_by bigint REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_knowledge_graphs_status CHECK (status IN ('draft', 'active', 'archived'))
);
CREATE UNIQUE INDEX uk_knowledge_graphs_public_id ON knowledge_graphs(public_id);
CREATE UNIQUE INDEX uk_knowledge_graphs_space ON knowledge_graphs(space_id);
CREATE UNIQUE INDEX uk_knowledge_graphs_ontology ON knowledge_graphs(ontology_id);
CREATE UNIQUE INDEX uk_knowledge_graphs_org_name ON knowledge_graphs(org_id, name);
CREATE INDEX idx_knowledge_graphs_org_status ON knowledge_graphs(org_id, status);
