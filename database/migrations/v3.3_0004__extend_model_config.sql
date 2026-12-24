-- Provider package/extensions and model display name, capabilities and sampling settings.
ALTER TABLE model_providers
  ADD COLUMN package varchar(128) NOT NULL DEFAULT '',
  ADD COLUMN settings jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE model_profiles
  ADD COLUMN name varchar(128) NOT NULL DEFAULT '',
  ADD COLUMN capabilities jsonb NOT NULL DEFAULT '{"input":["text"],"output":["text"]}'::jsonb,
  ADD COLUMN settings jsonb NOT NULL DEFAULT '{}'::jsonb;
