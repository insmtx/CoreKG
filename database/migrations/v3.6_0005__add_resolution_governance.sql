-- Resolution governance (stage 1 task 1.2): explainable/reproducible candidates
-- and human decision audit. Forward only; nullable columns, no data rewrite.
-- The pair unique index uk_resolution_candidates_namespace_pair already exists
-- (v3.2_0004__contract_namespace.sql); the status enum stays
-- proposed|accepted|rejected (broader candidate lifecycle is a later task).

ALTER TABLE resolution_candidates ADD COLUMN explanation jsonb;
ALTER TABLE resolution_candidates ADD COLUMN match_input_hash varchar(64);
ALTER TABLE resolution_candidates ADD COLUMN matcher_version varchar(32);
ALTER TABLE resolution_candidates ADD COLUMN model_profile_id bigint;
ALTER TABLE resolution_candidates
  ADD CONSTRAINT fk_resolution_candidates_model_profile
  FOREIGN KEY (model_profile_id) REFERENCES model_profiles(id);
ALTER TABLE resolution_candidates ADD COLUMN prompt_version varchar(32);
ALTER TABLE resolution_candidates ADD COLUMN decided_by bigint;
ALTER TABLE resolution_candidates
  ADD CONSTRAINT fk_resolution_candidates_decided_by
  FOREIGN KEY (decided_by) REFERENCES users(id);
ALTER TABLE resolution_candidates ADD COLUMN decided_at timestamptz;
ALTER TABLE resolution_candidates ADD COLUMN reason text;

-- Review fix I5: property blocking finds shared key/value pairs via jsonb
-- containment (@>) instead of O(n^2) jsonb_each x jsonb_each enumeration.
-- This migration is pre-release (never applied to a deployed environment), so
-- the supporting index lands here instead of a follow-up migration.
CREATE INDEX idx_entities_properties_gin ON entities USING gin (properties);
