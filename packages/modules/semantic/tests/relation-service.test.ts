import { describe, expect, it } from "vitest";
import type {
  EntityRepository,
  OntologyPort,
  RelationRepository,
} from "../src/application/ports.js";
import { RelationService } from "../src/application/relation-service.js";
import type { Entity } from "../src/domain/entity.js";
import { normalizeEntityName } from "../src/domain/entity.js";
import type { Relation } from "../src/domain/relation.js";

const subject: Entity = {
  id: 1,
  publicId: "ent1",
  orgId: 1,
  spaceId: 2,
  classId: 10,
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
  list: async () => ({ items: [], nextCursor: null }),
};

function ontology(ok = true): OntologyPort {
  return {
    resolveClass: async () => 10,
    resolveRelationType: async (_orgId, name) => (name === "EMPLOYED_BY" ? 7 : undefined),
    validateEntity: async () => ({ ok: true, errors: [] }),
    validateRelation: async () =>
      ok ? { ok: true, errors: [] } : { ok: false, errors: [{ code: "class_mismatch", field: "object" }] },
    validateFact: async () => ({ ok: true, errors: [] }),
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
        spaceId: input.spaceId,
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
    async list() {
      return { items: inserted, nextCursor: null };
    },
  };
  return { repo, inserted };
}

const validFrom = new Date("2026-01-01T00:00:00Z");
const base = {
  orgId: 1,
  spaceId: 2,
  subjectId: 1,
  relationType: "EMPLOYED_BY",
  objectId: 2,
  createdBy: 9,
};

describe("RelationService.create", () => {
  it("stores a valid relation as proposed", async () => {
    const { repo, inserted } = relationRepo();
    const service = new RelationService(repo, entities, ontology());
    const relation = await service.create({ ...base, validFrom });
    expect(relation.status).toBe("proposed");
    expect(inserted[0]?.relationTypeId).toBe(7);
  });

  it("rejects an inverted validity window", async () => {
    const service = new RelationService(relationRepo().repo, entities, ontology());
    await expect(
      service.create({ ...base, validFrom, validTo: new Date("2025-01-01T00:00:00Z") }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("rejects a self relation", async () => {
    const service = new RelationService(relationRepo().repo, entities, ontology());
    await expect(service.create({ ...base, objectId: 1, validFrom })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
  });

  it("rejects a relation that fails ontology validation", async () => {
    const service = new RelationService(relationRepo().repo, entities, ontology(false));
    await expect(service.create({ ...base, validFrom })).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });
  });
});
