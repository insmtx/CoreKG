import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { normalizeEntityName, type Entity } from "../domain/entity.js";
import type { EntityRepository, OntologyPort } from "./ports.js";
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
    private readonly ontology: OntologyPort,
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

  merge(input: ResolutionServiceInput): Promise<void> {
    return this.transactions.run(async ({ resolutions, entities }) => {
      const candidate = await resolutions.findCandidate(input.orgId, input.candidatePublicId);
      if (candidate === undefined) {
        throw new AppError("not_found", 404, "resolution candidate not found");
      }
      if (candidate.status !== "proposed") {
        throw new AppError("conflict", 409, "resolution candidate already decided");
      }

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

      const updated = await resolutions.setMergedInto({
        entityId: merged.id,
        canonicalId: canonical.id,
        expectedVersion: merged.version,
      });
      if (!updated) {
        throw new AppError("conflict", 409, "entity changed while merging");
      }
      await resolutions.insertMerge({
        orgId: input.orgId,
        namespaceId: candidate.namespaceId,
        canonicalId: canonical.id,
        mergedId: merged.id,
        mergedBy: input.actorId,
        reason: input.reason,
      });
      await resolutions.markCandidate(candidate.id, "accepted");
    });
  }

  split(input: {
    orgId: Id;
    sourcePublicId: string;
    names: string[];
    actorId: Id;
    reason: string;
  }): Promise<void> {
    return this.transactions.run(async ({ resolutions, entities }) => {
      const source = await entities.findByPublicId(input.orgId, input.sourcePublicId);
      if (source === undefined) {
        throw new AppError("not_found", 404, "entity not found");
      }
      // Split siblings are written under the current binding, like any entity write.
      const ref = await this.ontology.resolveClass(source.namespaceId, { classId: source.classId });
      if (ref === undefined) {
        throw new AppError("conflict", 409, "entity class is not in the bound ontology");
      }
      // Siblings carry the source's properties and pass the same bound-EOV
      // validation as any entity write; an invalid source fails the whole split.
      const validation = await this.ontology.validateEntity({
        namespaceId: source.namespaceId,
        classKey: ref.classKey,
        properties: source.properties,
      });
      if (!validation.ok) {
        const error = validation.errors[0]!;
        throw new AppError("invalid_argument", 400, `split rejected: ${error.code} on ${error.field}`);
      }

      const splitIds: Id[] = [];
      for (const { name, normalized } of uniqueNames(input.names)) {
        const hits = await resolutions.findByName({
          namespaceId: source.namespaceId,
          classId: ref.classId,
          normalizedName: normalized,
        });
        if (hits.some((hit) => hit.mergedInto === null)) {
          throw new AppError("conflict", 409, `${name} is already a live entity`);
        }
        const restore = hits.find((hit) => hit.mergedInto !== null);
        if (restore !== undefined) {
          const root = await resolveRoot(entities, restore.id);
          if (root.id !== source.id) {
            throw new AppError("conflict", 409, `${name} belongs to another entity`);
          }
          const updated = await resolutions.clearMergedInto({
            entityId: restore.id,
            expectedVersion: restore.version,
          });
          if (!updated) {
            throw new AppError("conflict", 409, "entity changed while splitting");
          }
          splitIds.push(restore.id);
          continue;
        }

        const created = await entities.insert({
          orgId: source.orgId,
          namespaceId: source.namespaceId,
          classId: ref.classId,
          classKey: ref.classKey,
          effectiveOntologyVersionId: ref.eovId,
          canonicalName: name,
          normalizedName: normalized,
          properties: source.properties,
          visibility: source.visibility,
          confidence: null,
          createdBy: input.actorId,
          status: "published",
        });
        splitIds.push(created.id);
      }

      await resolutions.insertSplit({
        orgId: input.orgId,
        namespaceId: source.namespaceId,
        sourceEntityId: source.id,
        splitIds,
        operator: input.actorId,
        reason: input.reason,
      });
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

function uniqueNames(names: string[]): Array<{ name: string; normalized: string }> {
  const seen = new Set<string>();
  const result: Array<{ name: string; normalized: string }> = [];
  for (const name of names) {
    const normalized = normalizeEntityName(name);
    if (normalized === "") {
      throw new AppError("invalid_argument", 400, "split name is empty");
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push({ name: name.trim(), normalized });
  }
  if (result.length === 0) {
    throw new AppError("invalid_argument", 400, "split requires at least one name");
  }
  return result;
}
