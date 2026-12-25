import { describe, expect, it } from "vitest";
import { PassageIndexEvolutionService } from "../src/application/index-evolution-service.js";

function harness(staleIds: number[] = []) {
  const submitted: Array<{ versionId: number; chunkerVersion?: string }> = [];
  const service = new PassageIndexEvolutionService({
    repository: {
      async findStaleChunkerVersions(input) {
        return {
          versionIds: input.limit === undefined ? staleIds : staleIds.slice(0, input.limit),
          nextCursor: input.limit !== undefined && staleIds.length > input.limit ? staleIds[input.limit]! : null,
        };
      },
      async chunkerStatus() {
        return {
          totalVersions: 2,
          staleVersions: 1,
          byChunkerVersion: [
            { chunkerVersion: "heading-v1", versions: 1 },
            { chunkerVersion: "v3", versions: 1 },
          ],
        };
      },
    },
    enqueuer: {
      async submit(versionId, options) {
        submitted.push({ versionId, ...(options?.chunkerVersion === undefined ? {} : { chunkerVersion: options.chunkerVersion }) });
        return { created: versionId % 2 === 1 };
      },
    },
  });
  return { service, submitted };
}

describe("passage index evolution service", () => {
  it("returns chunker version status for the current target", async () => {
    const { service } = harness();
    await expect(service.status()).resolves.toEqual({
      targetChunkerVersion: "v3",
      totalVersions: 2,
      staleVersions: 1,
      byChunkerVersion: [
        { chunkerVersion: "heading-v1", versions: 1 },
        { chunkerVersion: "v3", versions: 1 },
      ],
    });
  });

  it("enqueues stale versions and counts idempotent duplicates", async () => {
    const { service, submitted } = harness([3, 4]);
    await expect(service.rebuild({ chunkerVersion: "heading-v1", limit: 10 })).resolves.toEqual({
      targetChunkerVersion: "heading-v1",
      scanned: 2,
      enqueued: 1,
      alreadyQueued: 1,
      nextCursor: null,
    });
    expect(submitted).toEqual([
      { versionId: 3, chunkerVersion: "heading-v1" },
      { versionId: 4, chunkerVersion: "heading-v1" },
    ]);
  });

  it("rejects unknown chunker versions and invalid limits", async () => {
    const { service } = harness();
    await expect(service.status({ chunkerVersion: "nope" })).rejects.toMatchObject({
      code: "invalid_argument",
      message: "chunker_version_invalid",
    });
    await expect(service.rebuild({ limit: 0 })).rejects.toMatchObject({
      code: "invalid_argument",
      message: "limit_invalid",
    });
    await expect(service.rebuild({ limit: 501 })).rejects.toMatchObject({
      code: "invalid_argument",
      message: "limit_invalid",
    });
  });
});
