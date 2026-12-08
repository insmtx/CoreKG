import {
  PostgresOutboxWriter,
  type Db,
  type ObjectStoragePort,
} from "@corekg/framework";
import type { PipelineStarter } from "@corekg/document";
import {
  PipelineOrchestrator,
  PostgresPipelineRepository,
  createPipelineStarter as createSharedStarter,
  type ProfileService,
} from "@corekg/pipeline";
import { contentKindOf, createParseEnqueuer, type ParseService } from "@corekg/processing";

export interface PipelineStarterDeps {
  db: Db;
  storage: ObjectStoragePort;
  profiles: () => ProfileService | undefined;
  /** Defaults to the real orchestrator over the PG pipeline repository. */
  orchestrator?: (db: Db) => PipelineOrchestrator;
  /** Legacy fallback when no effective profile exists; defaults to the parse queue. */
  enqueue?: (db: Db) => { enqueue: ParseService["enqueue"] };
}

export function createPipelineStarter(deps: PipelineStarterDeps): PipelineStarter {
  return createSharedStarter({
    db: deps.db,
    profiles: deps.profiles,
    contentKindOf,
    orchestrator:
      deps.orchestrator ??
      ((db: Db) =>
        new PipelineOrchestrator({
          db,
          repository: new PostgresPipelineRepository(db),
          outbox: new PostgresOutboxWriter(),
        })),
    enqueue: deps.enqueue ?? ((db: Db) => createParseEnqueuer(db, { storage: deps.storage })),
  });
}
