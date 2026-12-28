import { describe, expect, it } from "vitest";
import {
  classAncestryKeys,
  effectiveProperties,
  isDescendantOf,
  mergeOntologyLayers,
  type OntologyItemSource,
  type OntologyLayerClass,
  type OntologyLayerDefinition,
} from "../src/domain/ontology-resolution.js";

const platform = { layer: "platform" as const, familyId: 1, ontologyVersionId: 10, version: 1 };
const industry = { layer: "industry" as const, familyId: 2, ontologyVersionId: 11, version: 1 };

function cls(key: string, patch: Partial<OntologyLayerClass> = {}): OntologyLayerClass {
  return { key, name: key, description: "", properties: [], ...patch };
}

function layer(
  source: OntologyItemSource,
  classes: OntologyLayerClass[],
): OntologyLayerDefinition {
  return { source, classes, relations: [] };
}

const prop = (key: string, required: boolean) => ({
  key,
  name: key,
  type: "string" as const,
  required,
  enumValues: null,
  isIdentifier: false,
});

describe("mergeOntologyLayers subclass semantics", () => {
  it("carries parentKey into the resolved view and keeps it across layers", () => {
    const view = mergeOntologyLayers([
      layer(platform, [
        cls("person", { properties: [prop("name", true)] }),
        cls("employee", { parentKey: "person", properties: [prop("employee_id", true)] }),
      ]),
      layer(industry, [cls("employee", { parentKey: "person", properties: [prop("badge", false)] })]),
    ]);
    const employee = view.classes.find((c) => c.key === "employee");
    expect(employee?.parentKey).toBe("person");
    expect(view.classes.find((c) => c.key === "person")?.parentKey).toBeNull();
    // A re-declaration without parentKey keeps the inherited parent link.
    expect(employee?.properties.map((p) => p.key).sort()).toEqual(["badge", "employee_id"]);
  });

  it("rejects a parent key that resolves in no layer", () => {
    expect(() =>
      mergeOntologyLayers([layer(platform, [cls("employee", { parentKey: "ghost" })])]),
    ).toThrowError(expect.objectContaining({ code: "ontology_conflict", status: 422 }));
  });

  it("rejects a parent cycle instead of truncating it", () => {
    expect(() =>
      mergeOntologyLayers([
        layer(platform, [
          cls("a", { parentKey: "b" }),
          cls("b", { parentKey: "a" }),
        ]),
      ]),
    ).toThrowError(expect.objectContaining({ code: "ontology_conflict", status: 422 }));
    expect(() =>
      mergeOntologyLayers([layer(platform, [cls("a", { parentKey: "a" })])]),
    ).toThrowError(expect.objectContaining({ code: "ontology_conflict", status: 422 }));
  });
});

describe("resolved-view ancestry helpers", () => {
  const view = mergeOntologyLayers([
    layer(platform, [
      cls("person", { properties: [prop("name", true), prop("status", false)] }),
      cls("employee", { parentKey: "person", properties: [prop("status", true), prop("badge", false)] }),
      cls("manager", { parentKey: "employee", properties: [] }),
    ]),
  ]);

  it("walks ancestry nearest-first including the class itself", () => {
    expect(classAncestryKeys(view, "manager")).toEqual(["manager", "employee", "person"]);
    expect(classAncestryKeys(view, "person")).toEqual(["person"]);
    expect(classAncestryKeys(view, "ghost")).toEqual([]);
  });

  it("merges inherited properties nearest-wins, keeping inherited required", () => {
    const properties = effectiveProperties(view, "manager");
    const byKey = new Map(properties.map((p) => [p.key, p]));
    expect([...byKey.keys()].sort()).toEqual(["badge", "name", "status"]);
    expect(byKey.get("name")?.required).toBe(true);
    // The nearest declaration of status wins over the ancestor's.
    expect(byKey.get("status")?.required).toBe(true);
    expect(byKey.get("status")?.source.ontologyVersionId).toBe(10);
  });

  it("accepts descendants for endpoint checks", () => {
    expect(isDescendantOf(view, "manager", "person")).toBe(true);
    expect(isDescendantOf(view, "employee", "person")).toBe(true);
    expect(isDescendantOf(view, "person", "employee")).toBe(false);
    expect(isDescendantOf(view, "person", "person")).toBe(true);
  });
});
