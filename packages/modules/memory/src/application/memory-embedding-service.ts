import {
  AppError,
  type Job,
  type JobHandler,
} from "@corekg/framework";
import type { MemoryItem } from "../domain/memory.js";
import type {
  MemoryEmbeddingGateway,
  MemoryEmbeddingIndexer,
  MemoryVectorCandidate,
  MemoryVectorRepository,
  MemoryVectorRecallPort,
  VectorRebuildOutcome,
  VectorWriteOutcome,
} from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

/** Design §10.3: re-embed runs on the memory queue as a bounded batch loop. */
export const MEMORY_REEMBED_JOB_TYPE = "memory_reembed";
export const MEMORY_REEMBED_QUEUE = "memory";
export const DEFAULT_REEMBED_BATCH = 100;
const MAX_REEMBED_PASSES = 20;
const DEFAULT_VECTOR_TOP_K = 10;
const VECTOR_UNAVAILABLE = "vector_unavailable";

export interface MemoryEmbeddingServiceDeps {
  gateway: MemoryEmbeddingGateway;
  /** Injected port (application must not import infrastructure); use PostgresMemoryVectorRepository. */
  repository: MemoryVectorRepository;
  /** Batch size per rebuild pass; default 100. */
  batchSize?: number;
}

export interface WriteVectorsInput {
  orgId: number;
  memoryId: number;
  memoryVersionId: number;
  profileId: number;
  embedding: number[];
}

export interface RebuildInput {
  orgId: number;
  profileId: number;
  batchSize?: number;
}

export interface RecallVectorInput {
  actor: { orgId: number };
  query: string;
  /** Query a specific (possibly retired) profile; defaults to the primary one. */
  profileId?: number;
  limit?: number;
}

/** Minimal contract the reembed job handler depends on. */
export interface MemoryRebuildRunner {
  rebuild(input: RebuildInput): Promise<VectorRebuildOutcome>;
}

const positiveInt = (value: number, field: string): number => {
  if (!Number.isInteger(value) || value <= 0) throw INVALID(`${field} must be a positive integer`);
  return value;
};

const isVector = (embedding: unknown): embedding is number[] =>
  Array.isArray(embedding) && embedding.length > 0 && embedding.every((value) => Number.isFinite(value));

/**
 * Embedding projection over `memory_vectors` (design §10.3): per-profile
 * idempotent writes, bounded rebuild sweeps and profile-scoped ANN recall.
 * Every vector read/write degrades to null/skipped when the projection is
 * unavailable, never by failing the caller's operation.
 */
export class MemoryEmbeddingService
  implements MemoryEmbeddingIndexer, MemoryVectorRecallPort, MemoryRebuildRunner
{
  private readonly repository: MemoryVectorRepository;

  constructor(private readonly deps: MemoryEmbeddingServiceDeps) {
    this.repository = deps.repository;
  }

  /** Idempotent (memory, version, profile) upsert; skipped when unprojectable. */
  async writeVectors(input: WriteVectorsInput): Promise<VectorWriteOutcome> {
    positiveInt(input.orgId, "orgId");
    positiveInt(input.memoryId, "memoryId");
    positiveInt(input.memoryVersionId, "memoryVersionId");
    positiveInt(input.profileId, "profileId");
    if (!isVector(input.embedding)) throw INVALID("embedding must be a non-empty finite vector");
    if (!(await this.repository.vectorAvailable())) {
      return { written: false, skipped: true, reason: VECTOR_UNAVAILABLE };
    }
    await this.repository.upsertVector({
      memoryId: input.memoryId,
      memoryVersionId: input.memoryVersionId,
      profileId: input.profileId,
      embedding: input.embedding,
    });
    return { written: true, skipped: false };
  }

  /** One batch of active current versions missing `profileId`, then re-check. */
  async rebuild(input: RebuildInput): Promise<VectorRebuildOutcome> {
    const orgId = positiveInt(input.orgId, "orgId");
    const profileId = positiveInt(input.profileId, "profileId");
    const batchSize = positiveInt(input.batchSize ?? this.deps.batchSize ?? DEFAULT_REEMBED_BATCH, "batchSize");
    if (!(await this.repository.vectorAvailable())) {
      return { embedded: 0, skipped: 0, done: true, reason: VECTOR_UNAVAILABLE };
    }
    const candidates = await this.repository.findMissingForProfile({ orgId, profileId, limit: batchSize });
    if (candidates.length === 0) return { embedded: 0, skipped: 0, done: true };
    const vectors = await this.deps.gateway.embed(
      orgId,
      candidates.map((candidate) => candidate.content),
      profileId,
    );
    let embedded = 0;
    let skipped = 0;
    for (const [index, candidate] of candidates.entries()) {
      const embedding = vectors[index];
      // One bad vector must not abort the whole batch (gateway throws propagate).
      if (embedding === undefined || !isVector(embedding)) {
        skipped += 1;
        continue;
      }
      await this.repository.upsertVector({
        memoryId: candidate.memoryId,
        memoryVersionId: candidate.memoryVersionId,
        profileId,
        embedding,
      });
      embedded += 1;
    }
    const remaining = await this.repository.findMissingForProfile({ orgId, profileId, limit: 1 });
    return { embedded, skipped, done: remaining.length === 0 };
  }

  /** ANN candidates for one profile; `null` means unavailable/degraded. */
  async recallVector(input: RecallVectorInput): Promise<MemoryVectorCandidate[] | null> {
    const orgId = positiveInt(input.actor.orgId, "orgId");
    if (input.query.length === 0) throw INVALID("query is required");
    const limit = positiveInt(input.limit ?? DEFAULT_VECTOR_TOP_K, "limit");
    if (!(await this.repository.vectorAvailable())) return null;
    let profileId: number;
    if (input.profileId !== undefined) {
      profileId = positiveInt(input.profileId, "profileId");
      if (!(await this.repository.profileExists({ orgId, profileId }))) return null;
    } else {
      const primary = await this.deps.gateway.primaryProfile(orgId);
      if (primary === undefined) return null;
      profileId = primary.id;
    }
    const vectors = await this.deps.gateway.embed(orgId, [input.query], profileId);
    const embedding = vectors[0];
    if (embedding === undefined || !isVector(embedding)) return null;
    return this.repository.nearestForProfile({ orgId, profileId, embedding, limit });
  }

  /** MemoryVectorRecallPort adapter used by MemoryRecallService. */
  async candidates(input: {
    orgId: number;
    query: string;
    limit: number;
  }): Promise<MemoryVectorCandidate[] | null> {
    return this.recallVector({ actor: { orgId: input.orgId }, query: input.query, limit: input.limit });
  }

  /** Post-commit hook: index the item's current version under the primary profile. */
  async indexItem(input: { orgId: number; item: MemoryItem }): Promise<void> {
    const versionId = input.item.currentVersionId;
    if (versionId === null) return;
    if (!(await this.repository.vectorAvailable())) return;
    const profile = await this.deps.gateway.primaryProfile(input.orgId);
    if (profile === undefined) return;
    const vectors = await this.deps.gateway.embed(input.orgId, [input.item.content], profile.id);
    const embedding = vectors[0];
    if (embedding === undefined || !isVector(embedding)) return;
    await this.writeVectors({
      orgId: input.orgId,
      memoryId: input.item.id,
      memoryVersionId: versionId,
      profileId: profile.id,
      embedding,
    });
  }
}

/**
 * memory_reembed job: loops `rebuild` until done. Permanently unembeddable rows
 * keep `done` false, so the loop is bounded at 20 passes (one job never spins).
 */
export function createMemoryReembedHandler(deps: { service: MemoryRebuildRunner }): JobHandler {
  return async (job: Job): Promise<void> => {
    const payload = (typeof job.payload === "object" && job.payload !== null ? job.payload : {}) as {
      orgId?: unknown;
      profileId?: unknown;
      batchSize?: unknown;
    };
    const orgId = payload.orgId;
    const profileId = payload.profileId;
    const batchSize = payload.batchSize;
    if (
      typeof orgId !== "number" || !Number.isInteger(orgId) || orgId <= 0 ||
      typeof profileId !== "number" || !Number.isInteger(profileId) || profileId <= 0 ||
      (batchSize !== undefined &&
        (typeof batchSize !== "number" || !Number.isInteger(batchSize) || batchSize <= 0))
    ) {
      throw new Error("org_id_and_profile_id_required");
    }
    for (let pass = 0; pass < MAX_REEMBED_PASSES; pass += 1) {
      const result = await deps.service.rebuild({
        orgId,
        profileId,
        ...(batchSize === undefined ? {} : { batchSize }),
      });
      if (result.done) return;
    }
  };
}
