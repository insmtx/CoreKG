import { AppError } from "@corekg/framework";
import type { MemoryEmbeddingGateway } from "../application/ports.js";

/**
 * Structural slice of `ModelGatewayService` this adapter needs; keeps the
 * memory package free of a model-gateway dependency (backend/worker pass
 * their existing gateway instance).
 */
export interface ModelGatewayEmbeddingSource {
  primaryProfile(
    orgId: number,
    scene: "embedding",
  ): Promise<{ id: number; dimensions: number | null } | undefined>;
  embed(request: {
    orgId: number;
    profileId: number;
    texts: string[];
  }): Promise<{ vectors: Array<number[] | null>; failedIndices: number[] }>;
}

const FAILED = (message: string): AppError =>
  new AppError("embedding_failed", 502, `embedding_failed: ${message}`);

/** Maps null/absent profiles to `undefined` (embeddings are optional per org). */
export function createMemoryEmbeddingGateway(source: ModelGatewayEmbeddingSource): MemoryEmbeddingGateway {
  const resolvePrimary = async (
    orgId: number,
  ): Promise<{ id: number; dimensions: number } | undefined> => {
    const profile = await source.primaryProfile(orgId, "embedding");
    if (profile === undefined || profile.dimensions === null || profile.dimensions <= 0) {
      return undefined;
    }
    return { id: profile.id, dimensions: profile.dimensions };
  };
  return {
    primaryProfile: (orgId) => resolvePrimary(orgId),
    async embed(orgId, texts, profileId) {
      let targetId = profileId;
      let dimensions: number | undefined;
      if (targetId === undefined) {
        const primary = await resolvePrimary(orgId);
        if (primary === undefined) throw FAILED("no active embedding profile");
        targetId = primary.id;
        dimensions = primary.dimensions;
      }
      const { vectors } = await source.embed({ orgId, profileId: targetId, texts });
      return texts.map((_, index) => {
        const vector = vectors[index] ?? null;
        if (vector === null) throw FAILED(`missing vector for text ${index}`);
        if (dimensions !== undefined && vector.length !== dimensions) {
          throw new AppError(
            "embedding_dimension_mismatch",
            502,
            `embedding_dimension_mismatch: expected ${dimensions}, got ${vector.length}`,
            { expected: dimensions, actual: vector.length },
          );
        }
        return vector;
      });
    },
  };
}
