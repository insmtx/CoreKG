import { describe, expect, it } from "vitest";
import type { EntityRepository, FactRepository, OntologyPort } from "../src/application/ports.js";
import { FactService } from "../src/application/fact-service.js";
import type { Entity } from "../src/domain/entity.js";
import { formatFactValue, type Fact, type FactValue } from "../src/domain/fact.js";
import { normalizeEntityName } from "../src/domain/entity.js";
import { fakeAuthority } from "./support/acl.js";
import { fakeAliasMethods, fakeEntityWriteMethods } from "./support/entity-repo.js";
import { emptyGraphQuery, memKnowledgeTransactions } from "./support/knowledge.js";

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

const entities: EntityRepository = {
  findByNaturalKey: async () => undefined,
  findById: async (id) => (id === 1 ? subject : undefined),
  findByPublicId: async () => undefined,
  insert: async () => subject,
  update: async () => undefined,
  list: async () => ({ items: [], nextCursor: null }),
  ...fakeAliasMethods(),
  ...fakeEntityWriteMethods(),
};

const ontology: OntologyPort = {
  resolveClass: async () => undefined,
  resolveRelationType: async () => undefined,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
  resolveFactProperty: async (_ns, _classKey, predicate) =>
    predicate === "age" ? { propertyId: 7, propertyKey: "age", eovId: 100 } : undefined,
  boundEovId: async () => 100,
  effectiveView: async () => undefined,
};

function factRepo(): { repo: FactRepository; inserted: Fact[] } {
  const inserted: Fact[] = [];
  const repo: FactRepository = {
    async insert(input) {
      const fact: Fact = {
        id: 1,
        publicId: "fct1",
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subjectId: input.subjectId,
        subjectPublicId: "ent1",
        predicate: input.predicate,
        effectiveOntologyVersionId: input.effectiveOntologyVersionId,
        propertyKey: input.propertyKey,
        propertyId: input.propertyId,
        value: input.value,
        validFrom: input.validFrom,
        validTo: input.validTo,
        recordedAt: new Date(),
        visibility: input.visibility,
        status: input.status,
        version: 1,
        confidence: input.confidence,
      };
      inserted.push(fact);
      return fact;
    },
    async findByPublicId() {
      return inserted[0];
    },
    async findById(id) {
      return inserted.find((item) => item.id === id);
    },
    async lockByPublicId() {
      return inserted[0];
    },
    async update() {
      return undefined;
    },
    async setStatus() {
      return undefined;
    },
    async list() {
      return { items: inserted, nextCursor: null };
    },
    async listConflicts() {
      return [];
    },
    async listBySubject() {
      return [];
    },
    async findOverlapConflict() {
      return undefined;
    },
    async listRevisions() {
      return { items: [], nextCursor: null };
    },
    async delete() {
      return false;
    },
  };
  return { repo, inserted };
}

function service(repo: FactRepository): FactService {
  return new FactService(
    repo,
    entities,
    ontology,
    fakeAuthority(),
    memKnowledgeTransactions(repo),
    emptyGraphQuery(),
  );
}

describe("formatFactValue", () => {
  it("renders each typed value as its text form", () => {
    const values: FactValue[] = [
      { type: "string", value: "42" },
      { type: "number", value: 42 },
      { type: "time", value: new Date("2026-01-01T00:00:00Z") },
      { type: "bool", value: true },
    ];
    expect(values.map(formatFactValue)).toEqual([
      "42",
      "42",
      "2026-01-01T00:00:00.000Z",
      "true",
    ]);
  });
});

describe("FactService.create", () => {
  const base = {
    orgId: 1,
    namespaceId: 2,
    subjectId: 1,
    predicate: "age",
    createdBy: 9,
  };

  it("stores a typed fact as proposed, stamped with the bound EOV", async () => {
    const { repo, inserted } = factRepo();
    const fact = await service(repo).create({
      ...base,
      value: { type: "number", value: 42 },
    });
    expect(fact.status).toBe("proposed");
    expect(inserted[0]?.value).toEqual({ type: "number", value: 42 });
    expect(inserted[0]).toMatchObject({
      effectiveOntologyVersionId: 100,
      propertyKey: "age",
      propertyId: 7,
    });
  });

  it("rejects a predicate the bound ontology does not declare (§6.3)", async () => {
    const { repo } = factRepo();
    await expect(
      service(repo).create({
        ...base,
        predicate: "shoe_size",
        value: { type: "number", value: 42 },
      }),
    ).rejects.toMatchObject({ code: "unknown_predicate", status: 422 });
  });

  it("rejects an inverted validity window", async () => {
    const svc = service(factRepo().repo);
    await expect(
      svc.create({
        ...base,
        value: { type: "string", value: "x" },
        validFrom: new Date("2026-02-01T00:00:00Z"),
        validTo: new Date("2026-01-01T00:00:00Z"),
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });
});
