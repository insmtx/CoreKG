-- Excel sheets: one row per parsed sheet, plus one dynamic data table per sheet.
-- Data tables live in the same schema and are named excel_data_<sheet id>; the
-- application validates that shape before quoting, and drops them on purge.

CREATE TABLE excel_sheets (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id),
  space_id bigint NOT NULL REFERENCES knowledge_spaces(id),
  document_id bigint NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  document_version_id bigint NOT NULL REFERENCES document_versions(id) ON DELETE RESTRICT,
  sheet_index integer NOT NULL,
  sheet_name text NOT NULL,
  header_row integer NOT NULL DEFAULT 1,
  total_rows bigint NOT NULL DEFAULT 0,
  total_columns integer NOT NULL DEFAULT 0,
  columns jsonb NOT NULL DEFAULT '[]'::jsonb,
  data_table varchar(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_excel_sheets_status CHECK (status IN ('active', 'invalid')),
  CONSTRAINT ck_excel_sheets_shape CHECK (data_table ~ '^excel_data_[0-9]+$')
);
CREATE UNIQUE INDEX uk_excel_sheets_public_id ON excel_sheets(public_id);
CREATE UNIQUE INDEX uk_excel_sheets_version_index
  ON excel_sheets(document_version_id, sheet_index);
CREATE UNIQUE INDEX uk_excel_sheets_active_name
  ON excel_sheets(document_id, sheet_name) WHERE status = 'active';
CREATE INDEX idx_excel_sheets_space_status ON excel_sheets(space_id, status);
