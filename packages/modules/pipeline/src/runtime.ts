import { PostgresOutboxWriter, type Db, type PluginRegistry } from "@corekg/framework";
import { PipelineOrchestrator } from "./application/orchestrator.js";
import {
  type DocumentVersionPort,
  type PipelineRepository,
  type PipelineStartInput,
  type StageConfigResolver,
} from "./application/ports.js";
import { PostgresDocumentVersionPort } from "./infrastructure/postgres-document-version.port.js";
import { PostgresPipelineRepository } from "./infrastructure/postgres-pipeline.repository.js";

export interface PipelineStarter {
  start(input: PipelineStartInput): Promise<void>;
}

export interface PipelineRuntime {
  repository: PipelineRepository;
  orchestrator: PipelineOrchestrator;
  starter: PipelineStarter;
}

export interface PipelineRuntimeDeps {
  db: Db;
  registry: PluginRegistry;
  repository?: PipelineRepository;
  documentVersions?: DocumentVersionPort;
  stageConfigResolver?: StageConfigResolver;
  now?: () => Date;
}

/** Builds the ledger repository, orchestrator and the starter injected into document ingest. */
export function createPipelineRuntime(deps: PipelineRuntimeDeps): PipelineRuntime {
  const repository = deps.repository ?? new PostgresPipelineRepository(deps.db);
  const orchestrator = new PipelineOrchestrator({
    db: deps.db,
    repository,
    outbox: new PostgresOutboxWriter(),
    registry: deps.registry,
    documentVersions: deps.documentVersions ?? new PostgresDocumentVersionPort(deps.db),
    ...(deps.stageConfigResolver === undefined
      ? {}
      : { stageConfigResolver: deps.stageConfigResolver }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  return {
    repository,
    orchestrator,
    starter: {
      start: async (input) => {
        await orchestrator.start(input);
      },
    },
  };
}
