import { AppError } from "@corekg/framework";
import { CHUNKER_VERSION } from "../domain/passage.js";
import { resolveChunkerStrategy } from "./chunker-strategy.js";
import type { PassageIndexEnqueuer } from "./index-enqueuer.js";
import type { PassageRepository } from "./ports.js";

export interface ChunkerStatus {
  targetChunkerVersion: string;
  totalVersions: number;
  staleVersions: number;
  byChunkerVersion: Array<{ chunkerVersion: string; versions: number }>;
}

export interface RebuildBatchResult {
  targetChunkerVersion: string;
  scanned: number;
  enqueued: number;
  alreadyQueued: number;
  nextCursor: number | null;
}

const MAX_REBUILD_BATCH = 500;

/** Detects and enqueues chunker-version rebuilds for current versions. */
export class PassageIndexEvolutionService {
  constructor(
    private readonly deps: {
      repository: Pick<PassageRepository, "chunkerStatus" | "findStaleChunkerVersions">;
      enqueuer: Pick<PassageIndexEnqueuer, "submit">;
    },
  ) {}

  async status(
    input: { orgId?: number; namespaceId?: number; chunkerVersion?: string } = {},
  ): Promise<ChunkerStatus> {
    const target = targetVersion(input.chunkerVersion);
    const snapshot = await this.deps.repository.chunkerStatus({
      targetChunkerVersion: target,
      ...(input.orgId === undefined ? {} : { orgId: input.orgId }),
      ...(input.namespaceId === undefined ? {} : { namespaceId: input.namespaceId }),
    });
    return { targetChunkerVersion: target, ...snapshot };
  }

  async rebuild(
    input: {
      orgId?: number;
      namespaceId?: number;
      chunkerVersion?: string;
      limit?: number;
      afterVersionId?: number;
    } = {},
  ): Promise<RebuildBatchResult> {
    const target = targetVersion(input.chunkerVersion);
    const limit = input.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_REBUILD_BATCH) {
      throw new AppError("invalid_argument", 400, "limit_invalid");
    }
    const page = await this.deps.repository.findStaleChunkerVersions({
      targetChunkerVersion: target,
      limit,
      ...(input.orgId === undefined ? {} : { orgId: input.orgId }),
      ...(input.namespaceId === undefined ? {} : { namespaceId: input.namespaceId }),
      ...(input.afterVersionId === undefined ? {} : { afterVersionId: input.afterVersionId }),
    });
    let enqueued = 0;
    let alreadyQueued = 0;
    for (const versionId of page.versionIds) {
      const result = await this.deps.enqueuer.submit(versionId, { chunkerVersion: target });
      if (result.created) {
        enqueued += 1;
      } else {
        alreadyQueued += 1;
      }
    }
    return {
      targetChunkerVersion: target,
      scanned: page.versionIds.length,
      enqueued,
      alreadyQueued,
      nextCursor: page.nextCursor,
    };
  }
}

function targetVersion(value: string | undefined): string {
  const target = value ?? CHUNKER_VERSION;
  if (resolveChunkerStrategy(target) === undefined) {
    throw new AppError("invalid_argument", 400, "chunker_version_invalid");
  }
  return target;
}
