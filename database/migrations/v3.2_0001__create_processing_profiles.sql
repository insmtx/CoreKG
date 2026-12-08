-- V3.2 processing profiles: ordered plugin stages per space and content kind.
-- Stages are compiled from the profile into pipeline_steps at run time.
-- Forward only. Applied once; checksum drift fails startup.

CREATE TABLE processing_profiles (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  name varchar(64) NOT NULL,
  version int NOT NULL,
  content_kind varchar(16) NOT NULL DEFAULT 'text',
  stages jsonb NOT NULL,
  corpus_governance jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_default boolean NOT NULL DEFAULT false,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_processing_profiles_kind CHECK (content_kind IN ('text','excel')),
  CONSTRAINT ck_processing_profiles_status CHECK (status IN ('active','archived'))
);
CREATE UNIQUE INDEX uk_processing_profiles_public_id ON processing_profiles(public_id);
CREATE UNIQUE INDEX uk_processing_profiles_version ON processing_profiles(space_id, name, version);
CREATE UNIQUE INDEX uk_processing_profiles_default ON processing_profiles(space_id, content_kind)
  WHERE is_default AND status = 'active';
CREATE INDEX idx_processing_profiles_space_status ON processing_profiles(space_id, status);
