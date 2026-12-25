-- Align passage/chunk defaults with the only supported default chunker.
ALTER TABLE passages ALTER COLUMN chunker_version SET DEFAULT 'v3';
ALTER TABLE chunks ALTER COLUMN chunker_version SET DEFAULT 'v3';
