-- Index failures keep their reason on the version so operators can see why a
-- parsed document never became searchable. Forward-only.

ALTER TABLE document_versions
  ADD COLUMN index_error text NOT NULL DEFAULT '';
