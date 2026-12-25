-- V3.5 namespace composite constraints. Forward-only.
-- Core knowledge chain rows must stay inside one namespace even if a caller
-- passes a foreign key id without checking the owner namespace.

-- Missing namespace foreign keys on tables that gained namespace_id in v3.2.
ALTER TABLE pipeline_runs
  ADD CONSTRAINT fk_pipeline_runs_namespace
  FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE pipeline_steps
  ADD CONSTRAINT fk_pipeline_steps_namespace
  FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE tag_groups
  ADD CONSTRAINT fk_tag_groups_namespace
  FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE tags
  ADD CONSTRAINT fk_tags_namespace
  FOREIGN KEY (namespace_id) REFERENCES namespaces(id);
ALTER TABLE lexicon_entries
  ADD CONSTRAINT fk_lexicon_entries_namespace
  FOREIGN KEY (namespace_id) REFERENCES namespaces(id);

-- Composite parent keys: (namespace_id, id).
ALTER TABLE documents
  ADD CONSTRAINT uk_documents_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE document_versions
  ADD CONSTRAINT uk_document_versions_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE document_nodes
  ADD CONSTRAINT uk_document_nodes_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE evidences
  ADD CONSTRAINT uk_evidences_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE sources
  ADD CONSTRAINT uk_sources_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE processing_profiles
  ADD CONSTRAINT uk_processing_profiles_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE pipeline_runs
  ADD CONSTRAINT uk_pipeline_runs_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE pipeline_steps
  ADD CONSTRAINT uk_pipeline_steps_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE pipeline_artifacts
  ADD CONSTRAINT uk_pipeline_artifacts_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE tag_groups
  ADD CONSTRAINT uk_tag_groups_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE tags
  ADD CONSTRAINT uk_tags_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE lexicon_entries
  ADD CONSTRAINT uk_lexicon_entries_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE passages
  ADD CONSTRAINT uk_passages_namespace_id UNIQUE (namespace_id, id);
ALTER TABLE chunks
  ADD CONSTRAINT uk_chunks_namespace_id UNIQUE (namespace_id, id);

-- Composite foreign keys: a referenced row must live in the same namespace.
ALTER TABLE document_versions
  ADD CONSTRAINT fk_document_versions_namespace_document
  FOREIGN KEY (namespace_id, document_id)
  REFERENCES documents(namespace_id, id) ON DELETE RESTRICT;

ALTER TABLE document_nodes
  ADD CONSTRAINT fk_document_nodes_namespace_document
  FOREIGN KEY (namespace_id, document_id)
  REFERENCES documents(namespace_id, id) ON DELETE RESTRICT;
ALTER TABLE document_nodes
  ADD CONSTRAINT fk_document_nodes_namespace_parent
  FOREIGN KEY (namespace_id, parent_id)
  REFERENCES document_nodes(namespace_id, id) ON DELETE RESTRICT;

ALTER TABLE passages
  ADD CONSTRAINT fk_passages_namespace_document
  FOREIGN KEY (namespace_id, document_id)
  REFERENCES documents(namespace_id, id) ON DELETE CASCADE;
ALTER TABLE passages
  ADD CONSTRAINT fk_passages_namespace_version
  FOREIGN KEY (namespace_id, document_version_id)
  REFERENCES document_versions(namespace_id, id) ON DELETE CASCADE;
ALTER TABLE passages
  ADD CONSTRAINT fk_passages_namespace_run
  FOREIGN KEY (namespace_id, run_id)
  REFERENCES pipeline_runs(namespace_id, id) ON DELETE RESTRICT;

ALTER TABLE chunks
  ADD CONSTRAINT fk_chunks_namespace_document
  FOREIGN KEY (namespace_id, document_id)
  REFERENCES documents(namespace_id, id) ON DELETE CASCADE;
ALTER TABLE chunks
  ADD CONSTRAINT fk_chunks_namespace_version
  FOREIGN KEY (namespace_id, document_version_id)
  REFERENCES document_versions(namespace_id, id) ON DELETE CASCADE;
ALTER TABLE chunks
  ADD CONSTRAINT fk_chunks_namespace_passage
  FOREIGN KEY (namespace_id, passage_id)
  REFERENCES passages(namespace_id, id) ON DELETE CASCADE;
ALTER TABLE chunks
  ADD CONSTRAINT fk_chunks_namespace_run
  FOREIGN KEY (namespace_id, run_id)
  REFERENCES pipeline_runs(namespace_id, id) ON DELETE RESTRICT;

ALTER TABLE evidences
  ADD CONSTRAINT fk_evidences_namespace_document
  FOREIGN KEY (namespace_id, document_id)
  REFERENCES documents(namespace_id, id) ON DELETE RESTRICT;
ALTER TABLE evidences
  ADD CONSTRAINT fk_evidences_namespace_version
  FOREIGN KEY (namespace_id, document_version_id)
  REFERENCES document_versions(namespace_id, id) ON DELETE RESTRICT;
ALTER TABLE evidences
  ADD CONSTRAINT fk_evidences_namespace_passage
  FOREIGN KEY (namespace_id, passage_id)
  REFERENCES passages(namespace_id, id) ON DELETE SET NULL (passage_id);

ALTER TABLE pipeline_steps
  ADD CONSTRAINT fk_pipeline_steps_namespace_run
  FOREIGN KEY (namespace_id, run_id)
  REFERENCES pipeline_runs(namespace_id, id) ON DELETE CASCADE;

ALTER TABLE pipeline_artifacts
  ADD CONSTRAINT fk_pipeline_artifacts_namespace_run
  FOREIGN KEY (namespace_id, run_id)
  REFERENCES pipeline_runs(namespace_id, id) ON DELETE CASCADE;
ALTER TABLE pipeline_artifacts
  ADD CONSTRAINT fk_pipeline_artifacts_namespace_step
  FOREIGN KEY (namespace_id, step_id)
  REFERENCES pipeline_steps(namespace_id, id) ON DELETE CASCADE;

ALTER TABLE tags
  ADD CONSTRAINT fk_tags_namespace_group
  FOREIGN KEY (namespace_id, group_id)
  REFERENCES tag_groups(namespace_id, id) ON DELETE CASCADE;

ALTER TABLE lexicon_entries
  ADD CONSTRAINT fk_lexicon_entries_namespace_parent
  FOREIGN KEY (namespace_id, parent_id)
  REFERENCES lexicon_entries(namespace_id, id) ON DELETE CASCADE;
