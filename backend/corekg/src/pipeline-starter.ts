import {
  PostgresOutboxWriter,
  type Db,
  type ObjectStoragePort,
} from "@corekg/framework";
import type { PipelineStarter } from "@corekg/document";
import {
  PipelineOrchestrator,
  PostgresPipelineRepository,
  type ProfileService,
} from "@corekg/pipeline";
import { createParseEnqueuer, routeParser, type ParseService } from "@corekg/processing";

export interface PipelineStarterDeps {
  db: Db;
  storage: ObjectStoragePort;
  profiles: () => ProfileService | undefined;
  /** Defaults to the real orchestrator over the PG pipeline repository. */
  orchestrator?: (db: Db) => PipelineOrchestrator;
  /** Legacy fallback when no effective profile exists; defaults to the parse queue. */
  enqueue?: (db: Db) => { enqueue: ParseService["enqueue"] };
}

/**
 * Routes an upload either into the pluginized pipeline (resolved default profile)
 * or back to the legacy parse queue. Content kind comes from the mime, not the
 * version row, because `contentKind` is only written after parsing.
 */
export function createPipelineStarter(deps: PipelineStarterDeps): PipelineStarter {
  const orchestrator =
    deps.orchestrator ??
    ((db: Db) =>
      new PipelineOrchestrator({
        db,
        repository: new PostgresPipelineRepository(db),
        outbox: new PostgresOutboxWriter(),
      }));
  const enqueue = deps.enqueue ?? ((db: Db) => createParseEnqueuer(db, { storage: deps.storage }));

  return {
    async start(input) {
      const route = routeParser({ mimeType: input.mimeType, fileName: input.fileName });
      const kind =
        typeof route === "object" ? undefined : route === "excel" ? "excel" : "text";
      const profile =
        kind === undefined ? undefined : await deps.profiles()?.effective(input.spaceId, kind);
      if (profile === undefined) {
        await enqueue(deps.db).enqueue({
          orgId: input.orgId,
          spaceId: input.spaceId,
          versionId: input.versionId,
          mimeType: input.mimeType,
          fileName: input.fileName,
        });
        return;
      }
      await orchestrator(deps.db).start({
        orgId: input.orgId,
        spaceId: input.spaceId,
        documentId: input.documentId,
        documentVersionId: input.versionId,
        profile,
      });
    },
  };
}
