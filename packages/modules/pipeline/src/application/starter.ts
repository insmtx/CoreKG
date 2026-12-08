import type { Db } from "@corekg/framework";
import type { ContentKind } from "../domain/profile.js";
import type { PipelineOrchestrator } from "./orchestrator.js";
import type { ProfileService } from "./profile-service.js";

export interface PipelineEnqueuer {
  enqueue(input: {
    orgId: number; spaceId: number; versionId: number; mimeType: string; fileName: string;
  }): Promise<unknown>;
}

export interface PipelineStarterDeps {
  db: Db;
  profiles: () => ProfileService | undefined;
  /** Mime→content kind; undefined means no profile can serve the input (legacy fallback). */
  contentKindOf: (input: { mimeType: string; fileName: string }) => ContentKind | undefined;
  orchestrator: (db: Db) => PipelineOrchestrator;
  enqueue: (db: Db) => PipelineEnqueuer;
}

export interface PipelineStarterStart {
  start(input: {
    orgId: number; spaceId: number; documentId: number; versionId: number;
    mimeType: string; fileName: string; contentKind?: ContentKind;
  }): Promise<void>;
}

/**
 * Routes an upload either into the pluginized pipeline (resolved default profile)
 * or back to the legacy parse queue. Content kind comes from the mime, not the
 * version row, because `contentKind` is only written after parsing.
 */
export function createPipelineStarter(deps: PipelineStarterDeps): PipelineStarterStart {
  return {
    async start(input) {
      const kind = deps.contentKindOf({ mimeType: input.mimeType, fileName: input.fileName });
      const profile =
        kind === undefined ? undefined : await deps.profiles()?.effective(input.spaceId, kind);
      if (profile === undefined) {
        await deps.enqueue(deps.db).enqueue({
          orgId: input.orgId,
          spaceId: input.spaceId,
          versionId: input.versionId,
          mimeType: input.mimeType,
          fileName: input.fileName,
        });
        return;
      }
      await deps.orchestrator(deps.db).start({
        orgId: input.orgId,
        spaceId: input.spaceId,
        documentId: input.documentId,
        documentVersionId: input.versionId,
        profile,
      });
    },
  };
}
