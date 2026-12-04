-- Knowledge base metadata that the V2 frontend edits and displays.
-- Forward only.

ALTER TABLE knowledge_spaces
  ADD COLUMN description text NOT NULL DEFAULT '',
  ADD COLUMN data_source_type varchar(16) NOT NULL DEFAULT 'standard',
  ADD COLUMN data_source_subtype varchar(16) NOT NULL DEFAULT 'standard';
