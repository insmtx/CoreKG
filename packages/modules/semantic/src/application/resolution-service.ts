import { AppError, createId } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Entity } from "../domain/entity.js";
import type { EntityOperationPort, SplitSelection } from "./entity-operation-ports.js";
import type { EntityRepository } from "./ports.js";
import type {
  ResolutionCandidateView,
  ResolutionRepository,
  ResolutionTransactions,
} from "./resolution-ports.js";

export interface ResolutionServiceInput {
  orgId: Id;
  candidatePublicId: string;
  actorId: Id;
  reason: string;
}

export class ResolutionService {
  constructor(
    private readonly repo: ResolutionRepository,
    private readonly transactions: ResolutionTransactions,
    private readonly operations: EntityOperationPort,
  ) {}

  candidates(input: { orgId: Id; namespaceId: Id; limit?: number }): Promise<ResolutionCandidateView[]> {
    return this.repo.listCandidates({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      limit: Math.min(Math.max(input.limit ?? 50, 1), 200),
    });
  }

  /** Blocking is on `(namespace_id, class_id, normalized_name)`; later matchers add rows here. */
  generate(input: { orgId: Id; namespaceId: Id }): Promise<number> {
    return this.repo.generateCandidates(input.orgId, input.namespaceId);
  }

  async candidateNamespace(orgId: Id, publicId: string): Promise<Id> {
    const candidate = await this.repo.findCandidate(orgId, publicId);
    if (candidate === undefined) {
      throw new AppError("not_found", 404, "resolution candidate not found");
    }
    return candidate.namespaceId;
  }

  entityNamespace(orgId: Id, publicId: string): Promise<Id> {
    return this.transactions.run(async ({ entities }) => {
      const entity = await entities.findByPublicId(orgId, publicId);
      if (entity === undefined) {
        throw new AppError("not_found", 404, "entity not found");
      }
      return entity.namespaceId;
    });
  }

  reject(input: ResolutionServiceInput): Promise<void> {
    return this.transactions.run(async ({ resolutions }) => {
      const candidate = await resolutions.findCandidate(input.orgId, input.candidatePublicId);
      if (candidate === undefined) {
        throw new AppError("not_found", 404, "resolution candidate not found");
      }
      if (candidate.status !== "proposed") {
        throw new AppError("conflict", 409, "resolution candidate already decided");
      }
      await resolutions.markCandidate(candidate.id, "rejected");
    });
  }

  async merge(input: ResolutionServiceInput): Promise<void> {
    const candidate = await this.repo.findCandidate(input.orgId, input.candidatePublicId);
    if (candidate === undefined) {
      throw new AppError("not_found", 404, "resolution candidate not found");
    }
    if (candidate.status !== "proposed") {
      throw new AppError("conflict", 409, "resolution candidate already decided");
    }

    // Resolve the live roots here; the operation service re-validates and writes
    // everything (candidate mark + legacy audit included) in one transaction.
    const { canonicalPublicId, mergedPublicId } = await this.transactions.run(async ({ entities }) => {
      const first = await entities.findById(candidate.entityA);
      const second = await entities.findById(candidate.entityB);
      if (first === undefined || second === undefined) {
        throw new AppError("conflict", 409, "candidate entity no longer exists");
      }
      const rootA = await resolveRoot(entities, first.id);
      const rootB = await resolveRoot(entities, second.id);
      if (rootA.id === rootB.id) {
        throw new AppError("conflict", 409, "entities already resolve to the same row");
      }
      // Keep the root of an already-merged side; otherwise keep the older id.
      const canonical =
        first.mergedInto !== null
          ? rootA
          : second.mergedInto !== null
            ? rootB
            : rootA.id < rootB.id
              ? rootA
              : rootB;
      const merged = canonical.id === rootA.id ? rootB : rootA;
      return { canonicalPublicId: canonical.publicId, mergedPublicId: merged.publicId };
    });

    await this.operations.merge({
      orgId: input.orgId,
      namespaceId: candidate.namespaceId,
      canonicalPublicId,
      mergedPublicId,
      actorId: input.actorId,
      reason: input.reason,
      idempotencyKey: `resolution-merge:${candidate.publicId}`,
      resolutionCandidatePublicId: candidate.publicId,
    });
  }

  async split(input: {
    orgId: Id;
    sourcePublicId: string;
    /** Legacy route shape; normalized to one selection per name. */
    names?: string[];
    splits?: SplitSelection[];
    actorId: Id;
    reason: string;
    idempotencyKey?: string;
  }): Promise<void> {
    const splits = input.splits ?? (input.names ?? []).map((name) => ({ name }));
    const namespaceId = await this.entityNamespace(input.orgId, input.sourcePublicId);
    await this.operations.split({
      orgId: input.orgId,
      namespaceId,
      sourcePublicId: input.sourcePublicId,
      splits,
      actorId: input.actorId,
      reason: input.reason,
      // Legacy calls carry no key; each is a distinct split.
      idempotencyKey: input.idempotencyKey ?? `legacy-split:${createId()}`,
    });
  }
}

async function resolveRoot(entities: EntityRepository, entityId: Id): Promise<Entity> {
  let current = await entities.findById(entityId);
  if (current === undefined) {
    throw new AppError("conflict", 409, "entity disappeared");
  }
  const visited = new Set<Id>();
  let hops = 0;
  while (current.mergedInto !== null) {
    if (visited.has(current.id) || hops >= 5) {
      throw new AppError("conflict", 409, "merge cycle");
    }
    visited.add(current.id);
    const next = await entities.findById(current.mergedInto);
    if (next === undefined) {
      throw new AppError("conflict", 409, "dangling merge");
    }
    current = next;
    hops += 1;
  }
  return current;
}
