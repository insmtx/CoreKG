import { describe, expect, it } from "vitest";
import { OntologyService } from "../src/application/ontology-service.js";
import type {
  OntologyClassRecord,
  OntologyPropertyRecord,
  OntologyRelationRecord,
  OntologyRepository,
} from "../src/application/ports.js";

const CLASSES: OntologyClassRecord[] = [
  { id: 1, ontologyId: 10, parentId: null, name: "Person", layer: "platform", version: 1 },
  { id: 2, ontologyId: 10, parentId: 1, name: "Employee", layer: "platform", version: 1 },
  { id: 3, ontologyId: 10, parentId: null, name: "Organization", layer: "platform", version: 1 },
  { id: 4, ontologyId: 10, parentId: null, name: "Product", layer: "platform", version: 1 },
];

const PROPERTIES: OntologyPropertyRecord[] = [
  { classId: 1, name: "name", type: "string", required: true },
  { classId: 1, name: "age", type: "number", required: false },
  { classId: 3, name: "name", type: "string", required: true },
];

const RELATIONS: OntologyRelationRecord[] = [
  {
    id: 7,
    ontologyId: 10,
    name: "EMPLOYED_BY",
    subjectClassId: 1,
    objectClassId: 3,
    layer: "platform",
    version: 1,
  },
];

function repo(): OntologyRepository {
  const ancestryOf = (id: number): number[] => {
    const chain: number[] = [];
    let current = CLASSES.find((c) => c.id === id);
    while (current !== undefined) {
      chain.push(current.id);
      current = current.parentId === null ? undefined : CLASSES.find((c) => c.id === current?.parentId);
    }
    return chain;
  };
  return {
    async findClass(_orgId, name) {
      return CLASSES.find((c) => c.name === name);
    },
    async findClassById(_orgId, id) {
      return CLASSES.find((c) => c.id === id);
    },
    async findRelationType(_orgId, name) {
      return RELATIONS.find((r) => r.name === name);
    },
    async findRelationTypeById(_orgId, id) {
      return RELATIONS.find((r) => r.id === id);
    },
    async classAncestry(classId) {
      return ancestryOf(classId);
    },
    async propertiesForClasses(classIds) {
      return PROPERTIES.filter((p) => classIds.includes(p.classId));
    },
    async list() {
      return [];
    },
    async insertCustomerOntology() {
      throw new Error("not used");
    },
    async findOntologyById() {
      return undefined;
    },
    async bumpVersion() {
      return 1;
    },
    async listClasses() {
      return [];
    },
    async listProperties() {
      return [];
    },
    async createClass() {
      throw new Error("not used");
    },
    async updateClass() {
      return undefined;
    },
    async deleteClass() {
      return false;
    },
    async classInUse() {
      return false;
    },
    async listRelations() {
      return [];
    },
    async createRelation() {
      throw new Error("not used");
    },
    async updateRelation() {
      return undefined;
    },
    async deleteRelation() {
      return false;
    },
    async relationInUse() {
      return false;
    },
  };
}

const service = new OntologyService(repo());

describe("OntologyService.validateEntity", () => {
  it("reports a missing required property", async () => {
    const result = await service.validateEntity({ orgId: 1, classId: 1, properties: {} });
    expect(result).toEqual({ ok: false, errors: [{ code: "missing_required", field: "name" }] });
  });

  it("reports a wrong property type", async () => {
    const result = await service.validateEntity({
      orgId: 1,
      classId: 1,
      properties: { name: "Alice", age: "old" },
    });
    expect(result.errors).toContainEqual({ code: "type_mismatch", field: "age" });
  });

  it("reports a property the class does not declare", async () => {
    const result = await service.validateEntity({
      orgId: 1,
      classId: 1,
      properties: { name: "Alice", shoe_size: 42 },
    });
    expect(result.errors).toContainEqual({ code: "unknown_property", field: "shoe_size" });
  });

  it("inherits parent properties", async () => {
    const result = await service.validateEntity({
      orgId: 1,
      classId: 2,
      properties: { name: "Alice" },
    });
    expect(result.ok).toBe(true);
  });
});

describe("OntologyService.validateRelation", () => {
  const base = { orgId: 1, relationTypeId: 7, objectClassId: 3 };

  it("accepts a subclass where the parent class is declared", async () => {
    await expect(service.validateRelation({ ...base, subjectClassId: 2 })).resolves.toEqual({
      ok: true,
      errors: [],
    });
  });

  it("rejects an unrelated class", async () => {
    const result = await service.validateRelation({ ...base, subjectClassId: 4 });
    expect(result.errors).toEqual([{ code: "class_mismatch", field: "subject" }]);
  });
});

describe("OntologyService.validateFact", () => {
  it("accepts a declared predicate with the right type", async () => {
    await expect(
      service.validateFact({
        orgId: 1,
        subjectClassId: 1,
        predicate: "age",
        value: { type: "number", value: 42 },
      }),
    ).resolves.toEqual({ ok: true, errors: [] });
  });

  it("rejects a predicate the class does not declare", async () => {
    const result = await service.validateFact({
      orgId: 1,
      subjectClassId: 1,
      predicate: "shoe_size",
      value: { type: "number", value: 42 },
    });
    expect(result.errors).toEqual([{ code: "unknown_property", field: "predicate" }]);
  });
});
