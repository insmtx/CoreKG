import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import type {
  EntityRepository,
  OntologyPort,
  RelationRepository,
  RelationTransactions,
} from "../src/application/ports.js";
import { RelationService } from "../src/application/relation-service.js";
import type { Entity } from "../src/domain/entity.js";
import { normalizeEntityName } from "../src/domain/entity.js";
import type { Relation } from "../src/domain/relation.js";
import { fakeAuthority } from "./support/acl.js";
import { fakeAliasMethods, fakeEntityWriteMethods } from "./support/entity-repo.js";
import { fakeSnapshots } from "./support/snapshots.js";

const subject: Entity = {
  id: 1,
  publicId: "ent1",
  orgId: 1,
  namespaceId: 2,
  classId: 10,
  classKey: "person",
  className: "Person",
  canonicalName: "Alice",
  normalizedName: normalizeEntityName("Alice"),
  properties: {},
  visibility: "space",
  mergedInto: null,
  mergedIntoPublicId: null,
  version: 1,
  status: "published",
  confidence: null,
};
const object: Entity = { ...subject, id: 2, publicId: "ent2", canonicalName: "Acme" };

const entities: EntityRepository = {
  findByNaturalKey: async () => undefined,
  findById: async (id) => (id === 1 ? subject : id === 2 ? object : undefined),
  findByPublicId: async () => undefined,
  insert: async () => subject,
  update: async () => undefined,
  list: async () => ({ items: [], nextCursor: null }),
  ...fakeAliasMethods(),
  ...fakeEntityWriteMethods(),
};

function ontology(ok = true): OntologyPort {
  return {
    resolveClass: async () => ({ classId: 10, classKey: "person", eovId: 100 }),
    resolveRelationType: async (_ns, ref) =>
      ref.name === "EMPLOYED_BY" || ref.relationTypeId !== undefined
        ? {
            relationTypeId: ref.relationTypeId ?? 7,
            relationKey: "employed_by",
            eovId: 100,
            subjectClassKey: null,
            objectClassKey: null,
          }
        : undefined,
    validateEntity: async () => ({ ok: true, errors: [] }),
    validateRelation: async () =>
      ok ? { ok: true, errors: [] } : { ok: false, errors: [{ code: "class_mismatch", field: "object" }] },
    validateFact: async () => ({ ok: true, errors: [] }),
    resolveFactProperty: async () => ({ propertyId: 7, propertyKey: "age", eovId: 100 }),
    boundEovId: async () => 100,
    effectiveView: async () => undefined,
  };
}

function relationRepo(): { repo: RelationRepository; inserted: Relation[] } {
  const inserted: Relation[] = [];
  const repo: RelationRepository = {
    async insert(input) {
      const relation: Relation = {
        id: 1,
        publicId: "rel1",
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subjectId: input.subjectId,
        relationTypeId: input.relationTypeId,
        relationTypeName: "EMPLOYED_BY",
        subjectPublicId: "ent1",
        objectId: input.objectId,
        objectPublicId: "ent2",
        properties: input.properties,
        validFrom: input.validFrom,
        validTo: input.validTo,
        visibility: input.visibility,
        version: 1,
        status: input.status,
      };
      inserted.push(relation);
      return relation;
    },
    async findByPublicId() {
      return undefined;
    },
    async findById(id) {
      return inserted.find((item) => item.id === id);
    },
    async existsTriple() {
      return false;
    },
    async update() {
      return undefined;
    },
    async setStatus() {
      return undefined;
    },
    async listTouching() {
      return [];
    },
    async list() {
      return { items: inserted, nextCursor: null };
    },
    async lockByPublicId() {
      return undefined;
    },
    async delete() {
      return false;
    },
  };
  return { repo, inserted };
}

const validFrom = new Date("2026-01-01T00:00:00Z");
const base = {
  orgId: 1,
  namespaceId: 2,
  subjectId: 1,
  relationType: "EMPLOYED_BY",
  objectId: 2,
  createdBy: 9,
};

/** Same fake-transaction shape as the entity alias suite: no rollback, event capture. */
function fakeTransactions(repo: RelationRepository): {
  transactions: RelationTransactions;
  published: EventEnvelope[];
} {
  const published: EventEnvelope[] = [];
  return {
    published,
    transactions: {
      run: (fn) =>
        fn({
          relations: repo,
          publish: async (event) => {
            published.push(event);
            return true;
          },
          publishRecord: async () => undefined,
          snapshots: fakeSnapshots(),
          deleteEvidenceLinks: async () => undefined,
        }),
    },
  };
}

describe("RelationService.create", () => {
  it("stores a valid relation as proposed", async () => {
    const { repo, inserted } = relationRepo();
    const { transactions, published } = fakeTransactions(repo);
    const service = new RelationService(repo, entities, ontology(), fakeAuthority(), transactions);
    const relation = await service.create({ ...base, validFrom });
    expect(relation.status).toBe("proposed");
    expect(inserted[0]?.relationTypeId).toBe(7);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      event_type: "relation.created",
      aggregate_type: "relation",
      aggregate_id: String(relation.id),
      aggregate_version: relation.version,
      payload: { relation_id: String(relation.id) },
    });
  });

  it("rejects an inverted validity window", async () => {
    const repo = relationRepo().repo;
    const service = new RelationService(repo, entities, ontology(), fakeAuthority(), fakeTransactions(repo).transactions);
    await expect(
      service.create({ ...base, validFrom, validTo: new Date("2025-01-01T00:00:00Z") }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("rejects a self relation", async () => {
    const repo = relationRepo().repo;
    const service = new RelationService(repo, entities, ontology(), fakeAuthority(), fakeTransactions(repo).transactions);
    await expect(service.create({ ...base, objectId: 1, validFrom })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
  });

  it("rejects a relation that fails ontology validation", async () => {
    const repo = relationRepo().repo;
    const service = new RelationService(repo, entities, ontology(false), fakeAuthority(), fakeTransactions(repo).transactions);
    await expect(service.create({ ...base, validFrom })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
  });
});

describe("RelationService.update", () => {
  const rel: Relation = {
    id: 1,
    publicId: "rel1",
    orgId: 1,
    namespaceId: 2,
    subjectId: 1,
    relationTypeId: 7,
    relationTypeName: "EMPLOYED_BY",
    subjectPublicId: "ent1",
    objectId: 2,
    objectPublicId: "ent2",
    properties: { since: 2020 },
    validFrom: new Date("2020-01-01T00:00:00Z"),
    validTo: null,
    visibility: "space",
    version: 1,
    status: "published",
  };

  function repoWith(seed: Relation[]) {
    const items = [...seed];
    const repo: RelationRepository = {
      insert: async () => {
        throw new Error("unused");
      },
      list: async () => ({ items, nextCursor: null }),
      existsTriple: async () => false,
      findById: async (id) => items.find((item) => item.id === id),
      findByPublicId: async (orgId, publicId) =>
        items.find((item) => item.orgId === orgId && item.publicId === publicId),
      update: async (input) => {
        const index = items.findIndex((item) => item.id === input.id);
        if (index === -1) return undefined;
        const next: Relation = {
          ...items[index]!,
          relationTypeId: input.relationTypeId,
          properties: input.properties,
          validFrom: input.validFrom,
          validTo: input.validTo,
          version: items[index]!.version + 1,
        };
        items[index] = next;
        return next;
      },
      setStatus: async () => undefined,
      listTouching: async () => [],
      lockByPublicId: async (orgId, publicId) =>
        items.find((item) => item.orgId === orgId && item.publicId === publicId),
      delete: async () => false,
    };
    return { repo, items };
  }

  it("updates properties and validity with version increment", async () => {
    const { repo } = repoWith([rel]);
    const { transactions, published } = fakeTransactions(repo);
    const service = new RelationService(repo, entities, ontology(), fakeAuthority(), transactions);
    const updated = await service.update({
      orgId: 1,
      namespaceId: 2,
      publicId: "rel1",
      properties: { since: 2021 },
      validTo: new Date("2030-01-01T00:00:00Z"),
    });
    expect(updated.properties).toEqual({ since: 2021 });
    expect(updated.validTo?.toISOString()).toBe("2030-01-01T00:00:00.000Z");
    expect(updated.version).toBe(2);
    expect(updated.status).toBe("published");
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      event_type: "relation.updated",
      aggregate_id: String(updated.id),
      aggregate_version: 2,
      payload: { relation_id: String(updated.id) },
    });
  });

  it("rejects an inverted validity window", async () => {
    const { repo } = repoWith([rel]);
    const service = new RelationService(repo, entities, ontology(), fakeAuthority(), fakeTransactions(repo).transactions);
    await expect(
      service.update({
        orgId: 1,
        namespaceId: 2,
        publicId: "rel1",
        validFrom: new Date("2031-01-01T00:00:00Z"),
        validTo: new Date("2030-01-01T00:00:00Z"),
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("rejects a relation type incompatible with endpoints", async () => {
    const { repo } = repoWith([rel]);
    const service = new RelationService(repo, entities, ontology(false), fakeAuthority(), fakeTransactions(repo).transactions);
    await expect(
      service.update({ orgId: 1, namespaceId: 2, publicId: "rel1", relationTypeId: 9 }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });
});
