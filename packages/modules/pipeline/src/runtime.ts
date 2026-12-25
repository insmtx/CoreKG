import { PostgresOutboxWriter, type Db, type PluginCatalog } from "@corekg/framework";
import { PipelineOrchestrator } from "./application/orchestrator.js";
import {
  type DocumentVersionPort,
  type ExternalOperationDirectory,
  type PipelineRepository,
  type PipelineStartInput,
  type StageConfigResolver,
} from "./application/ports.js";
import { PostgresDocumentVersionPort } from "./infrastructure/postgres-document-version.port.js";
import { PostgresPipelineRepository } from "./infrastructure/postgres-pipeline.repository.js";

export interface PipelineStarter {
  start(input: PipelineStartInput): Promise<{ runPublicId: string; runId: number }>;
}

export interface PipelineRuntime {
  repository: PipelineRepository;
  orchestrator: PipelineOrchestrator;
  starter: PipelineStarter;
}

export interface PipelineRuntimeDeps {
  db: Db;
  catalog: PluginCatalog;
  repository?: PipelineRepository;
  documentVersions?: DocumentVersionPort;
  stageConfigResolver?: StageConfigResolver;
  externalOperations?: ExternalOperationDirectory;
  now?: () => Date;
}

/** Builds the ledger repository, orchestrator and the starter injected into document ingest. */
export function createPipelineRuntime(deps: PipelineRuntimeDeps): PipelineRuntime {
  const repository = deps.repository ?? new PostgresPipelineRepository(deps.db);
  const orchestrator = new PipelineOrchestrator({
    db: deps.db,
    repository,
    outbox: new PostgresOutboxWriter(),
    catalog: deps.catalog,
    documentVersions: deps.documentVersions ?? new PostgresDocumentVersionPort(deps.db),
    ...(deps.stageConfigResolver === undefined
      ? {}
      : { stageConfigResolver: deps.stageConfigResolver }),
    ...(deps.externalOperations === undefined
      ? {}
      : { externalOperations: deps.externalOperations }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  return {
    repository,
    orchestrator,
    starter: {
      start: async (input) => {
        const run = await orchestrator.start(input);
        return { runPublicId: run.publicId, runId: run.id };
      },
    },
  };
}
