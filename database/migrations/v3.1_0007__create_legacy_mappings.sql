-- Legacy id mappings: a V2 numeric id to the V3 internal id it now refers to.
-- V3 does not migrate V2 data; rows are written and read only by the legacy
-- adapters when an old client hands back an id it got from us.
-- org_id leads the key so two tenants cannot collide on a legacy number.

CREATE TABLE id_mappings (
  org_id bigint NOT NULL REFERENCES organizations(id),
  legacy_type varchar(32) NOT NULL,
  legacy_id varchar(64) NOT NULL,
  new_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, legacy_type, legacy_id)
);
CREATE INDEX idx_id_mappings_new ON id_mappings(org_id, legacy_type, new_id);
