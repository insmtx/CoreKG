import { describe, expect, it } from "vitest";
import { OntologyService } from "../src/application/ontology-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import type { OntologyRepository } from "../src/application/ports.js";
import type { GraphRepository } from "../src/application/graph-ports.js";
import type { OntologyResolutionStore } from "../src/application/ontology-resolver.js";
import { mergeOntologyLayers } from "../src/domain/ontology-resolution.js";

const NAMESPACE = 2;
const GRAPH = 5;
const PLATFORM_VERSION = 10;
const LOCAL_VERSION = 11;
const EOV = 100;

const platformSource = { layer: "platform" as const, familyId: 1, ontologyVersionId: PLATFORM_VERSION, version: 1 };
const localSource = { layer: "customer" as const, familyId: null, ontologyVersionId: LOCAL_VERSION, version: 1 };

/** Platform person + local tightening (adds optional title); one relation type. */
const view = mergeOntologyLayers([
  {
    source: platformSource,
    classes: [
      {
        key: "person",
        name: "Person",
        description: "",
        properties: [
          { key: "name", name: "name", type: "string", required: true, enumValues: null, isIdentifier: false },
          { key: "age", name: "age", type: "number", required: false, enumValues: null, isIdentifier: false },
        ],
      },
      { key: "organization", name: "Organization", description: "", properties: [] },
    ],
    relations: [
      {
        key: "employed_by",
        name: "EMPLOYED_BY",
        subjectClassKey: "person",
        objectClassKey: "organization",
        matchWeight: 1,
        excludesMatching: false,
      },
    ],
  },
  {
    source: localSource,
    classes: [
      {
        key: "person",
        name: "Person",
        description: "",
        properties: [
          { key: "title", name: "title", type: "string", required: false, enumValues: null, isIdentifier: false },
        ],
      },
    ],
    relations: [],
  },
]);

const repo = {
  async classKeyById(classId: number) {
    return classId === 1 ? "person" : classId === 3 ? "organization" : undefined;
  },
  async relationKeyById(relationId: number) {
    return relationId === 7 ? "employed_by" : undefined;
  },
  async classIdByKey(ontologyVersionId: number, classKey: string) {
    // The leaf layer that re-declares person supplies its row id.
    if (classKey === "person") {
      return ontologyVersionId === LOCAL_VERSION ? 4 : ontologyVersionId === PLATFORM_VERSION ? 1 : undefined;
    }
    return ontologyVersionId === PLATFORM_VERSION && classKey === "organization" ? 3 : undefined;
  },
  async relationIdByKey(ontologyVersionId: number, relationKey: string) {
    return ontologyVersionId === PLATFORM_VERSION && relationKey === "employed_by" ? 7 : undefined;
  },
  async list() {
    return [];
  },
} as unknown as OntologyRepository;

const store: OntologyResolutionStore = {
  async bindingEovId(graphId) {
    return graphId === GRAPH ? EOV : undefined;
  },
  async findEov(eovId) {
    if (eovId !== EOV) return undefined;
    return {
      id: EOV,
      publicId: "eov1",
      orgId: 1,
      namespaceId: NAMESPACE,
      graphId: GRAPH,
      contentHash: "hash",
      resolvedView: view,
      createdBy: 9,
      createdAt: new Date(0),
    };
  },
};

const graphs = {
  async findByNamespaceId(namespaceId: number) {
    return namespaceId === NAMESPACE ? ({ id: GRAPH } as never) : undefined;
  },
} as GraphRepository;

const service = new OntologyService(repo, new OntologyResolver(store), graphs);

describe("OntologyService.resolveClass", () => {
  it("resolves a display name to the bound EOV's logical key", async () => {
    await expect(service.resolveClass(NAMESPACE, { name: "Person" })).resolves.toEqual({
      classId: 4,
      classKey: "person",
      eovId: EOV,
    });
  });

  it("re-resolves an internal row id through the same EOV", async () => {
    await expect(service.resolveClass(NAMESPACE, { classId: 3 })).resolves.toEqual({
      classId: 3,
      classKey: "organization",
      eovId: EOV,
    });
  });

  it("returns undefined for names and ids outside the binding", async () => {
    await expect(service.resolveClass(NAMESPACE, { name: "Ghost" })).resolves.toBeUndefined();
    await expect(service.resolveClass(NAMESPACE, { classId: 99 })).resolves.toBeUndefined();
  });
});

describe("OntologyService.resolveRelationType", () => {
  it("resolves by name with endpoint keys", async () => {
    await expect(service.resolveRelationType(NAMESPACE, { name: "EMPLOYED_BY" })).resolves.toEqual({
      relationTypeId: 7,
      relationKey: "employed_by",
      eovId: EOV,
      subjectClassKey: "person",
      objectClassKey: "organization",
    });
  });

  it("returns undefined for an unknown type", async () => {
    await expect(service.resolveRelationType(NAMESPACE, { name: "ghost" })).resolves.toBeUndefined();
  });
});

describe("OntologyService.validateEntity", () => {
  it("reports a missing required property", async () => {
    const result = await service.validateEntity({ namespaceId: NAMESPACE, classKey: "person", properties: {} });
    expect(result).toEqual({ ok: false, errors: [{ code: "missing_required", field: "name" }] });
  });

  it("reports a wrong property type", async () => {
    const result = await service.validateEntity({
      namespaceId: NAMESPACE,
      classKey: "person",
      properties: { name: "Alice", age: "old" },
    });
    expect(result.errors).toContainEqual({ code: "type_mismatch", field: "age" });
  });

  it("reports a property the class does not declare", async () => {
    const result = await service.validateEntity({
      namespaceId: NAMESPACE,
      classKey: "person",
      properties: { name: "Alice", shoe_size: 42 },
    });
    expect(result.errors).toContainEqual({ code: "unknown_property", field: "shoe_size" });
  });

  it("keeps inherited platform properties and accepts local additions", async () => {
    const result = await service.validateEntity({
      namespaceId: NAMESPACE,
      classKey: "person",
      properties: { name: "Alice", title: "dev" },
    });
    expect(result.ok).toBe(true);
  });
});

describe("OntologyService.validateRelation", () => {
  const base = { namespaceId: NAMESPACE, relationKey: "employed_by", objectClassKey: "organization" };

  it("accepts matching endpoint keys", async () => {
    await expect(service.validateRelation({ ...base, subjectClassKey: "person" })).resolves.toEqual({
      ok: true,
      errors: [],
    });
  });

  it("rejects a mismatched subject key", async () => {
    const result = await service.validateRelation({ ...base, subjectClassKey: "product" });
    expect(result.errors).toEqual([{ code: "class_mismatch", field: "subject" }]);
  });

  it("rejects an unknown relation key", async () => {
    const result = await service.validateRelation({
      namespaceId: NAMESPACE,
      relationKey: "ghost",
      subjectClassKey: null,
      objectClassKey: null,
    });
    expect(result.errors).toEqual([{ code: "unknown_class", field: "relation_type" }]);
  });
});

describe("OntologyService.validateFact", () => {
  it("accepts a declared predicate with the right type", async () => {
    await expect(
      service.validateFact({
        namespaceId: NAMESPACE,
        subjectClassKey: "person",
        predicate: "age",
        value: { type: "number", value: 42 },
      }),
    ).resolves.toEqual({ ok: true, errors: [] });
  });

  it("rejects a predicate the class does not declare", async () => {
    const result = await service.validateFact({
      namespaceId: NAMESPACE,
      subjectClassKey: "person",
      predicate: "shoe_size",
      value: { type: "number", value: 42 },
    });
    expect(result.errors).toEqual([{ code: "unknown_property", field: "predicate" }]);
  });
});
