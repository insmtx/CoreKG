import { describe, expect, it } from "vitest";
import type {
  EntityRepository,
  FactRepository,
  OntologyPort,
} from "../src/application/ports.js";
import { FactService } from "../src/application/fact-service.js";
import type { Entity } from "../src/domain/entity.js";
import { formatFactValue, type Fact, type FactValue } from "../src/domain/fact.js";
import { normalizeEntityName } from "../src/domain/entity.js";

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

const entities: EntityRepository = {
  findByNaturalKey: async () => undefined,
  findById: async (id) => (id === 1 ? subject : undefined),
  findByPublicId: async () => undefined,
  insert: async () => subject,
  list: async () => ({ items: [], nextCursor: null }),
};

const ontology: OntologyPort = {
  resolveClass: async () => 10,
  resolveRelationType: async () => undefined,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
};

function factRepo(): { repo: FactRepository; inserted: Fact[] } {
  const inserted: Fact[] = [];
  const repo: FactRepository = {
    async insert(input) {
      const fact: Fact = {
        id: 1,
        publicId: "fct1",
        orgId: input.orgId,
        spaceId: input.spaceId,
        subjectId: input.subjectId,
        subjectPublicId: "ent1",
        predicate: input.predicate,
        value: input.value,
        validFrom: input.validFrom,
        validTo: input.validTo,
        recordedAt: new Date(),
        visibility: input.visibility,
        status: input.status,
      };
      inserted.push(fact);
      return fact;
    },
    async list() {
      return { items: inserted, nextCursor: null };
    },
  };
  return { repo, inserted };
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
    spaceId: 2,
    subjectId: 1,
    predicate: "age",
    createdBy: 9,
  };

  it("stores a typed fact as proposed", async () => {
    const { repo, inserted } = factRepo();
    const fact = await new FactService(repo, entities, ontology).create({
      ...base,
      value: { type: "number", value: 42 },
    });
    expect(fact.status).toBe("proposed");
    expect(inserted[0]?.value).toEqual({ type: "number", value: 42 });
  });

  it("rejects an inverted validity window", async () => {
    const service = new FactService(factRepo().repo, entities, ontology);
    await expect(
      service.create({
        ...base,
        value: { type: "string", value: "x" },
        validFrom: new Date("2026-02-01T00:00:00Z"),
        validTo: new Date("2026-01-01T00:00:00Z"),
      }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });
});
