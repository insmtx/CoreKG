import { describe, expect, it } from "vitest";
import type { EntityRepository, OntologyPort } from "../src/application/ports.js";
import type {
  ResolutionCandidateRecord,
  ResolutionRepository,
  ResolutionScope,
  ResolutionTransactions,
} from "../src/application/resolution-ports.js";
import { ResolutionService } from "../src/application/resolution-service.js";
import type { Entity } from "../src/domain/entity.js";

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
} {
  const merges: Array<{ canonicalId: number; mergedId: number }> = [];
  const entityRepo: EntityRepository = {
    findByNaturalKey: async () => undefined,
    findById: async (id) => entities.find((row) => row.id === id),
    findByPublicId: async (_orgId, publicId) => entities.find((row) => row.publicId === publicId),
    insert: async () => entities[0]!,
    update: async () => undefined,
    list: async () => ({ items: [], nextCursor: null }),
  };
  const repository: ResolutionRepository = {
    listCandidates: async () => [],
    findCandidate: async () => candidate,
    generateCandidates: async () => 0,
    markCandidate: async () => undefined,
    setMergedInto: async (input) => {
      const row = entities.find((item) => item.id === input.entityId);
      if (row === undefined) return false;
      row.mergedInto = input.canonicalId;
      return true;
    },
    clearMergedInto: async () => true,
    insertMerge: async (audit) => {
      merges.push({ canonicalId: audit.canonicalId, mergedId: audit.mergedId });
    },
    insertSplit: async () => undefined,
    findByName: async () => [],
  };
  const transactions: ResolutionTransactions = {
    run: <T>(fn: (scope: ResolutionScope) => Promise<T>) =>
      fn({ resolutions: repository, entities: entityRepo }),
  };
  // merge never resolves ontology; split (the only ontology user) is not exercised here.
  return { service: new ResolutionService(repository, transactions, {} as OntologyPort), merges };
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
