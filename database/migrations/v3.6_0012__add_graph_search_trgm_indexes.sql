-- V3 graph keyword search (task 3.3). Forward-only.
-- GIN trigram indexes back substring matching on the authoritative graph
-- columns; keyword search never reads the vector projection.
--
-- Extension objects live in public while migrations may run with a scoped
-- search_path (integration tests), so make public visible for this transaction.

DO $$
BEGIN
  PERFORM set_config('search_path', current_setting('search_path') || ',public', true);
END $$;

CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;

CREATE INDEX idx_entities_canonical_name_trgm ON entities USING gin (canonical_name gin_trgm_ops);
CREATE INDEX idx_entities_normalized_name_trgm ON entities USING gin (normalized_name gin_trgm_ops);
CREATE INDEX idx_entity_aliases_alias_trgm ON entity_aliases USING gin (alias gin_trgm_ops);
CREATE INDEX idx_entity_aliases_normalized_alias_trgm ON entity_aliases USING gin (normalized_alias gin_trgm_ops);
CREATE INDEX idx_ontology_relations_name_trgm ON ontology_relations USING gin (name gin_trgm_ops);
CREATE INDEX idx_facts_predicate_trgm ON facts USING gin (predicate gin_trgm_ops);
CREATE INDEX idx_facts_object_value_trgm ON facts USING gin (object_value gin_trgm_ops);
CREATE INDEX idx_events_event_type_trgm ON events USING gin (event_type gin_trgm_ops);
