import { describe, expect, it } from "vitest";
import type { EntityOperationPort, MergeInput } from "../src/application/entity-operation-ports.js";
import type { EntityRepository } from "../src/application/ports.js";
import type {
  ResolutionCandidateRecord,
  ResolutionRepository,
  ResolutionScope,
  ResolutionTransactions,
} from "../src/application/resolution-ports.js";
import { ResolutionService } from "../src/application/resolution-service.js";
import type { Entity } from "../src/domain/entity.js";
import { fakeAliasMethods } from "./support/entity-repo.js";

function entity(id: number, mergedInto: number | null): Entity {
  return {
    id,
    publicId: `ent${id}`,
    orgId: 1,
    namespaceId: 2,
    classId: 10,
    classKey: "person",
    className: "Person",
    canonicalName: `e${id}`,
    normalizedName: `e${id}`,
    properties: {},
    visibility: "space",
    mergedInto,
    mergedIntoPublicId: mergedInto === null ? null : `ent${mergedInto}`,
    version: 1,
    status: "published",
    confidence: null,
  };
}

function setup(entities: Entity[], candidate: ResolutionCandidateRecord): {
  service: ResolutionService;
  merges: Array<{ canonicalId: number; mergedId: number }>;
  decisions: Array<{ candidateId: number; status: string; decidedBy?: number; reason?: string }>;
} {
  const merges: Array<{ canonicalId: number; mergedId: number }> = [];
  const decisions: Array<{ candidateId: number; status: string; decidedBy?: number; reason?: string }> = [];
  const entityRepo: EntityRepository = {
    findByNaturalKey: async () => undefined,
    findById: async (id) => entities.find((row) => row.id === id),
    findByPublicId: async (_orgId, publicId) => entities.find((row) => row.publicId === publicId),
    insert: async () => entities[0]!,
    update: async () => undefined,
    list: async () => ({ items: [], nextCursor: null }),
    ...fakeAliasMethods(),
  };
  const repository: ResolutionRepository = {
    listCandidates: async () => [],
    findCandidate: async () => candidate,
    listBlockingPairs: async () => [],
    upsertCandidate: async () => "skipped",
    markCandidate: async (candidateId, status, decision) => {
      decisions.push({
        candidateId,
        status,
        ...(decision === undefined ? {} : { decidedBy: decision.decidedBy, reason: decision.reason }),
      });
    },
    setMergedInto: async (input) => {
      const row = entities.find((item) => item.id === input.entityId);
      if (row === undefined) return false;
      row.mergedInto = input.canonicalId;
      return true;
    },
    insertMerge: async (audit) => {
      merges.push({ canonicalId: audit.canonicalId, mergedId: audit.mergedId });
    },
    insertSplit: async () => undefined,
    findByName: async () => [],
  };
  const transactions: ResolutionTransactions = {
    run: <T>(fn: (scope: ResolutionScope) => Promise<T>) =>
      fn({ resolutions: repository, entities: entityRepo }),
    runExclusive: <T>(_namespaceId: number, fn: (scope: ResolutionScope) => Promise<T>) =>
      fn({ resolutions: repository, entities: entityRepo }),
  };
  // The operation service owns the write; the stub applies the same mutation so
  // the root-resolution pin (survivor of the merged side as canonical) stays observable.
  const operations: EntityOperationPort = {
    merge: async (input: MergeInput) => {
      const canonical = entities.find((row) => row.publicId === input.canonicalPublicId)!;
      const merged = entities.find((row) => row.publicId === input.mergedPublicId)!;
      merged.mergedInto = canonical.id;
      merges.push({ canonicalId: canonical.id, mergedId: merged.id });
      return { operationPublicId: "op1", affected: [] };
    },
    split: async () => {
      throw new Error("not exercised");
    },
    revert: async () => {
      throw new Error("not exercised");
    },
  };
  return { service: new ResolutionService(repository, transactions, operations), merges, decisions };
}

const candidate: ResolutionCandidateRecord = {
  id: 100,
  publicId: "res1",
  namespaceId: 2,
  entityA: 2,
  entityB: 3,
  status: "proposed",
};

describe("ResolutionService.merge", () => {
  it("keeps the survivor of an already-merged side as canonical", async () => {
    // 2 was merged into 1; 3 is live. The merge must put 3 under 1, not under 2.
    const entities = [entity(1, null), entity(2, 1), entity(3, null)];
    const { service, merges } = setup(entities, candidate);

    await service.merge({
      orgId: 1,
      candidatePublicId: "res1",
      actorId: 9,
      reason: "same person",
    });

    expect(merges).toEqual([{ canonicalId: 1, mergedId: 3 }]);
    expect(entities.find((row) => row.id === 3)?.mergedInto).toBe(1);
  });
});

describe("ResolutionService.reject", () => {
  it("persists the human decision audit with the rejection", async () => {
    const { service, decisions } = setup([entity(2, null), entity(3, null)], candidate);
    await service.reject({
      orgId: 1,
      candidatePublicId: "res1",
      actorId: 9,
      reason: "different people",
    });
    expect(decisions).toEqual([
      { candidateId: 100, status: "rejected", decidedBy: 9, reason: "different people" },
    ]);
  });
});
