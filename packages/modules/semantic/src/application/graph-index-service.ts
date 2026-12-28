import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { EntityRepository, EventRepository, FactRepository, RelationRepository } from "./ports.js";
import type { GraphSearchKind, GraphSearchVectorStore } from "./graph-search-port.js";
import { loadTargetSnapshot } from "./graph-index-targets.js";

/**
 * Structural slice of `ModelGatewayService` (same shape as the memory
 * adapter): keeps semantic free of a model-gateway dependency; the backend
 * and worker pass their existing gateway instance.
 */
export interface GraphIndexEmbeddingSource {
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

export type GraphIndexStatus = "indexed" | "invalidated" | "removed" | "skipped";

/**
 * Derived graph vector index (task 3.3 generalizes stage 1 task 1.5 to all
 * four kinds): idempotent index jobs re-read authoritative state after
 * embedding, so concurrent jobs and out-of-order delivery stay safe.
 */
export class GraphIndexService {
  constructor(
    private readonly deps: {
      authority: GraphReadContextAuthority;
      entities: EntityRepository;
      relations: RelationRepository;
      facts: FactRepository;
      events: EventRepository;
      vectors: GraphSearchVectorStore;
      embeddings: GraphIndexEmbeddingSource;
    },
  ) {}

  /** Stage-1 alias kept for existing callers. */
  async indexEntity(input: {
    orgId: Id;
    namespaceId: Id;
    entityId: Id;
  }): Promise<{ status: GraphIndexStatus }> {
    return this.indexTarget({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      targetType: "entity",
      targetId: input.entityId,
    });
  }

  async indexTarget(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: GraphSearchKind;
    targetId: Id;
  }): Promise<{ status: GraphIndexStatus }> {
    const target = {
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      targetType: input.targetType,
      targetId: input.targetId,
    };
    const repos = {
      entities: this.deps.entities,
      relations: this.deps.relations,
      facts: this.deps.facts,
      events: this.deps.events,
    };
    const load = () =>
      loadTargetSnapshot(repos, input.orgId, input.namespaceId, input.targetType, input.targetId);
    if (!(await this.deps.vectors.available())) return { status: "skipped" };
    const snapshot = await load();
    if (snapshot === undefined) {
      await this.deps.vectors.remove(target);
      return { status: "removed" };
    }
    if (!snapshot.live) {
      await this.deps.vectors.invalidate(target);
      return { status: "invalidated" };
    }
    const profile = await this.deps.embeddings.primaryProfile(input.orgId, "embedding");
    if (profile === undefined) return { status: "skipped" };
    let embedding: number[];
    try {
      embedding = await this.embedOne(input.orgId, profile.id, snapshot.text);
    } catch {
      // Derived projection: a failed embed leaves the row untouched; the next
      // change event enqueues a fresh job.
      return { status: "skipped" };
    }

    // Re-read after embedding: the row may have moved while the model ran.
    const current = await load();
    if (current === undefined) {
      await this.deps.vectors.remove(target);
      return { status: "removed" };
    }
    if (!current.live) {
      await this.deps.vectors.invalidate(target);
      return { status: "invalidated" };
    }
    if (current.version !== snapshot.version || current.hash !== snapshot.hash) {
      // Content drifted mid-embed; the change event enqueues its own job and
      // reads exclude the stale projection until then.
      return { status: "skipped" };
    }
    await this.deps.vectors.upsert({
      ...target,
      targetPublicId: current.publicId,
      targetVersion: current.version,
      contentHash: current.hash,
      modelProfileId: profile.id,
      embedding,
    });
    return { status: "indexed" };
  }

  private async embedOne(orgId: Id, profileId: Id, text: string): Promise<number[]> {
    const result = await this.deps.embeddings.embed({ orgId, profileId, texts: [text] });
    const vector = result.vectors[0];
    if (vector === null || vector === undefined || result.failedIndices.includes(0)) {
      throw new AppError("embedding_failed", 502, "graph index embedding failed");
    }
    return vector;
  }
}
