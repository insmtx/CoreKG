-- V3.5 document lifecycle metrics: page count, chunk count and durations.
ALTER TABLE document_versions
  ADD COLUMN page_count integer NOT NULL DEFAULT 0,
  ADD COLUMN chunk_count integer NOT NULL DEFAULT 0,
  ADD COLUMN parse_started_at timestamptz,
  ADD COLUMN parse_duration_ms bigint NOT NULL DEFAULT 0,
  ADD COLUMN index_duration_ms bigint NOT NULL DEFAULT 0;

ALTER TABLE document_versions
  ADD CONSTRAINT ck_document_versions_page_count CHECK (page_count >= 0),
  ADD CONSTRAINT ck_document_versions_chunk_count CHECK (chunk_count >= 0),
  ADD CONSTRAINT ck_document_versions_durations CHECK (
    parse_duration_ms >= 0 AND index_duration_ms >= 0
  );
