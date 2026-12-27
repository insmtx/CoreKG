import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import { entityContentHash, entityEmbeddingText, type Entity } from "../domain/entity.js";
import type { EntityRepository } from "./ports.js";
import type {
  GraphSearchHit,
  GraphSearchParams,
  GraphSearchPort,
  GraphSearchResult,
  GraphSearchVectorStore,
} from "./graph-search-port.js";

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

interface EntityContentSnapshot {
  entity: Entity;
  live: boolean;
  version: number;
  hash: string;
  text: string;
}

const DEAD_STATUSES = new Set(["merged", "deprecated", "rejected"]);

/**
 * Derived entity vector index (stage 1 task 1.5): idempotent index jobs plus
 * the semantic search read path. Jobs re-read authoritative state after
 * embedding; reads re-verify version and content hash so a stale projection
 * can never surface unreadable or outdated content.
 */
export class GraphIndexService implements GraphSearchPort {
  constructor(
    private readonly deps: {
      authority: GraphReadContextAuthority;
      entities: EntityRepository;
      vectors: GraphSearchVectorStore;
      embeddings: GraphIndexEmbeddingSource;
    },
  ) {}

  async indexEntity(input: {
    orgId: Id;
    namespaceId: Id;
    entityId: Id;
  }): Promise<{ status: GraphIndexStatus }> {
    const target = {
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      targetType: "entity" as const,
      targetId: input.entityId,
    };
    if (!(await this.deps.vectors.available())) return { status: "skipped" };
    const snapshot = await this.loadContent(input.orgId, input.namespaceId, input.entityId);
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
    const current = await this.loadContent(input.orgId, input.namespaceId, input.entityId);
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
      targetPublicId: current.entity.publicId,
      targetVersion: current.version,
      contentHash: current.hash,
      modelProfileId: profile.id,
      embedding,
    });
    return { status: "indexed" };
  }

  async search(params: GraphSearchParams, auth: AuthorizedGraphReadContext): Promise<GraphSearchResult> {
    const readFilter = this.deps.authority.verify(auth, {
      orgId: auth?.orgId ?? 0,
      namespaceId: auth?.namespaceId ?? 0,
    });
    const query = params.query.trim();
    if (query === "") {
      throw new AppError("invalid_argument", 400, "query is required");
    }
    const degraded: string[] = [];
    const kinds = params.kinds ?? ["entity"];
    if (kinds.some((kind) => kind !== "entity")) degraded.push("unsupported_kind");
    if (params.mode !== undefined && params.mode !== "semantic") degraded.push("unsupported_mode");
    if (params.asOf !== undefined) degraded.push("unsupported_as_of");
    if (params.cursor !== undefined) degraded.push("unsupported_cursor");
    if (!kinds.includes("entity")) return { hits: [], nextCursor: null, degraded };
    const empty = (extra: string[]): GraphSearchResult => ({
      hits: [],
      nextCursor: null,
      degraded: [...degraded, ...extra],
    });
    if (!(await this.deps.vectors.available())) return empty(["vector_unavailable"]);
    const profile = await this.deps.embeddings.primaryProfile(auth.orgId, "embedding");
    if (profile === undefined) return empty(["embedding_unavailable"]);
    let embedding: number[];
    try {
      embedding = await this.embedOne(auth.orgId, profile.id, query);
    } catch {
      return empty(["embedding_failed"]);
    }
    const neighbors = await this.deps.vectors.nearest({
      orgId: auth.orgId,
      namespaceId: auth.namespaceId,
      embedding,
      modelProfileId: profile.id,
      limit: clampLimit(params.limit),
      readFilter,
      caller: auth.caller,
    });
    const hits: GraphSearchHit[] = [];
    let stale = false;
    for (const neighbor of neighbors) {
      const content = await this.loadContent(auth.orgId, auth.namespaceId, neighbor.targetId);
      if (
        content === undefined ||
        !content.live ||
        content.version !== neighbor.targetVersion ||
        content.hash !== neighbor.contentHash
      ) {
        stale = true;
        continue;
      }
      hits.push({ kind: "entity", publicId: neighbor.targetPublicId, score: neighbor.score });
    }
    if (stale) degraded.push("index_stale_fallback");
    return { hits, nextCursor: null, degraded };
  }

  private async loadContent(
    orgId: Id,
    namespaceId: Id,
    entityId: Id,
  ): Promise<EntityContentSnapshot | undefined> {
    const entity = await this.deps.entities.findById(entityId);
    if (entity === undefined || entity.orgId !== orgId || entity.namespaceId !== namespaceId) {
      return undefined;
    }
    const aliases = await this.deps.entities.listAliases(entityId);
    const normalized = aliases.map((alias) => alias.normalizedAlias);
    return {
      entity,
      live: entity.mergedInto === null && !DEAD_STATUSES.has(entity.status),
      version: entity.version,
      hash: entityContentHash({
        canonicalName: entity.canonicalName,
        normalizedName: entity.normalizedName,
        classId: entity.classId,
        classKey: entity.classKey,
        properties: entity.properties,
        aliases: normalized,
      }),
      text: entityEmbeddingText(entity.canonicalName, normalized),
    };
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

function clampLimit(limit: number): number {
  // Non-finite limits (NaN/Infinity from bad callers) fall back to the default
  // instead of reaching SQL.
  if (!Number.isFinite(limit)) return 20;
  return Math.min(Math.max(limit, 1), 200);
}
