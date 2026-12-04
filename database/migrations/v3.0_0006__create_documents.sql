-- V3 documents, versions, directory tree and evidence. Forward-only.
-- documents.current_version_id has no FK: it and document_versions.document_id
-- are mutually dependent, and SwitchCurrent maintains the pointer.

CREATE TABLE documents (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  source_id bigint,
  title text NOT NULL DEFAULT '',
  mime_type varchar(128) NOT NULL DEFAULT '',
  current_version_id bigint,
  status varchar(16) NOT NULL DEFAULT 'active',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  deleted_at timestamptz,
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_documents_status CHECK (status IN ('active', 'deleted'))
);
CREATE UNIQUE INDEX uk_documents_public_id ON documents(public_id);
CREATE INDEX idx_documents_space_status ON documents(space_id, status);
CREATE INDEX idx_documents_org_status ON documents(org_id, status);
CREATE INDEX idx_documents_source ON documents(source_id);

CREATE TABLE document_versions (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  document_id bigint NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  version_no integer NOT NULL,
  content_hash varchar(64) NOT NULL,
  size bigint NOT NULL DEFAULT 0,
  mime_type varchar(128) NOT NULL DEFAULT '',
  storage_uri varchar(512) NOT NULL,
  ir_uri varchar(512) NOT NULL DEFAULT '',
  parser_version varchar(64) NOT NULL DEFAULT '',
  content_kind varchar(16) NOT NULL DEFAULT 'text',
  parse_status varchar(16) NOT NULL DEFAULT 'uploaded',
  index_status varchar(16) NOT NULL DEFAULT 'pending',
  status varchar(16) NOT NULL DEFAULT 'active',
  parse_error text NOT NULL DEFAULT '',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_document_versions_parse_status
    CHECK (parse_status IN ('uploaded', 'parsing', 'parsed', 'failed')),
  CONSTRAINT ck_document_versions_index_status
    CHECK (index_status IN ('pending', 'indexing', 'indexed', 'failed')),
  CONSTRAINT ck_document_versions_status
    CHECK (status IN ('active', 'superseded', 'invalid')),
  CONSTRAINT ck_document_versions_content_kind
    CHECK (content_kind IN ('text', 'excel'))
);
CREATE UNIQUE INDEX uk_document_versions_public_id ON document_versions(public_id);
CREATE UNIQUE INDEX uk_document_versions_hash ON document_versions(document_id, content_hash);
CREATE UNIQUE INDEX uk_document_versions_no ON document_versions(document_id, version_no);
CREATE INDEX idx_document_versions_space_status ON document_versions(space_id, status);
CREATE INDEX idx_document_versions_parse ON document_versions(parse_status);

CREATE TABLE document_nodes (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  document_id bigint REFERENCES documents(id) ON DELETE RESTRICT,
  parent_id bigint REFERENCES document_nodes(id) ON DELETE RESTRICT,
  name varchar(255) NOT NULL,
  is_dir boolean NOT NULL DEFAULT false,
  sort integer NOT NULL DEFAULT 0,
  deleted_at timestamptz,
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_document_nodes_kind
    CHECK ((is_dir AND document_id IS NULL) OR (NOT is_dir AND document_id IS NOT NULL))
);
CREATE UNIQUE INDEX uk_document_nodes_public_id ON document_nodes(public_id);
CREATE UNIQUE INDEX uk_document_nodes_document
  ON document_nodes(document_id) WHERE document_id IS NOT NULL;
CREATE UNIQUE INDEX uk_document_nodes_parent_name
  ON document_nodes(space_id, coalesce(parent_id, 0), name) WHERE deleted_at IS NULL;
CREATE INDEX idx_document_nodes_parent
  ON document_nodes(space_id, parent_id, sort) WHERE deleted_at IS NULL;

CREATE TABLE evidences (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  source_id bigint,
  document_id bigint REFERENCES documents(id) ON DELETE RESTRICT,
  document_version_id bigint REFERENCES document_versions(id) ON DELETE RESTRICT,
  passage_id bigint,
  block_id varchar(64) NOT NULL DEFAULT '',
  page integer,
  bbox jsonb,
  evidence_type varchar(32) NOT NULL,
  content text NOT NULL DEFAULT '',
  content_hash varchar(64) NOT NULL DEFAULT '',
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  confidence numeric(5, 4),
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_evidences_type CHECK (evidence_type IN (
    'document_passage', 'table_cell', 'figure', 'extractor_output', 'human_input'
  )),
  CONSTRAINT ck_evidences_status CHECK (status IN ('active', 'invalid', 'suspect'))
);
CREATE UNIQUE INDEX uk_evidences_public_id ON evidences(public_id);
CREATE UNIQUE INDEX uk_evidences_locator
  ON evidences(space_id, document_version_id, block_id, evidence_type)
  WHERE document_version_id IS NOT NULL AND block_id <> '';
CREATE INDEX idx_evidences_space_status ON evidences(space_id, status);
CREATE INDEX idx_evidences_doc_version ON evidences(document_version_id);

CREATE TABLE evidence_links (
  id bigserial PRIMARY KEY,
  evidence_id bigint NOT NULL REFERENCES evidences(id) ON DELETE CASCADE,
  target_type varchar(32) NOT NULL,
  target_id bigint NOT NULL,
  relation varchar(32) NOT NULL DEFAULT 'supports',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_evidence_links_target
    CHECK (target_type IN ('entity', 'relation', 'fact', 'event', 'passage'))
);
CREATE UNIQUE INDEX uk_evidence_links
  ON evidence_links(evidence_id, target_type, target_id, relation);
CREATE INDEX idx_evidence_links_target ON evidence_links(target_type, target_id);
