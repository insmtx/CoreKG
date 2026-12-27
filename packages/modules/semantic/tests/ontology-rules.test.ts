import { describe, expect, it } from "vitest";
import {
  entityRuleViolations,
  factRuleViolations,
  parseOntologyRule,
  relationRuleApplies,
  relationRuleViolations,
  validateRuleAgainstView,
  type OntologyRule,
  type RelationCardinalityRule,
  type ResolvedRule,
} from "../src/domain/ontology-rules.js";
import {
  mergeOntologyLayers,
  normalizeResolvedOntologyView,
  isResolvedOntologyView,
  RESOLVED_ONTOLOGY_SCHEMA_VERSION,
  type OntologyLayerDefinition,
  type OntologyItemSource,
} from "../src/domain/ontology-resolution.js";

const platform: OntologyItemSource = { layer: "platform", familyId: 1, ontologyVersionId: 10, version: 1 };
const customer: OntologyItemSource = { layer: "customer", familyId: 2, ontologyVersionId: 11, version: 1 };

function layer(source: OntologyItemSource, patch: Partial<OntologyLayerDefinition> = {}): OntologyLayerDefinition {
  return { source, classes: [], relations: [], ...patch };
}

/** person(name string, age number, status enum, joined time) + employee subclass; knows relation. */
function view() {
  return mergeOntologyLayers([
    layer(platform, {
      classes: [
        {
          key: "person", name: "Person", description: "",
          properties: [
            { key: "name", name: "name", type: "string", required: false, enumValues: null, isIdentifier: false },
            { key: "age", name: "age", type: "number", required: false, enumValues: null, isIdentifier: false },
            { key: "status", name: "status", type: "string", required: false, enumValues: ["active", "inactive"], isIdentifier: false },
            { key: "joined", name: "joined", type: "time", required: false, enumValues: null, isIdentifier: false },
          ],
        },
        { key: "employee", name: "Employee", description: "", parentKey: "person", properties: [] },
      ],
      relations: [
        { key: "knows", name: "KNOWS", subjectClassKey: "person", objectClassKey: "person", matchWeight: 1, excludesMatching: false },
      ],
    }),
  ]);
}

function resolved(rule: OntologyRule, severity: "error" | "warning" = "error", id = 1): ResolvedRule {
  return { id, severity, rule, source: platform, inherited: false };
}

const parse = (raw: unknown): OntologyRule => parseOntologyRule(raw);
const expectInvalid = (raw: unknown): void => {
  expect(() => parseOntologyRule(raw)).toThrowError(
    expect.objectContaining({ code: "ontology_rule_invalid", status: 422 }),
  );
};

describe("parseOntologyRule shape validation", () => {
  it("parses every valid kind", () => {
    expect(parse({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "gte", value: 18 }).kind).toBe("property_comparison");
    expect(parse({ schema_version: 1, kind: "property_range", class_key: "person", property_key: "age", min: 0, max: 120 }).kind).toBe("property_range");
    expect(parse({ schema_version: 1, kind: "property_regex", class_key: "person", property_key: "name", pattern: "^[A-Z]" }).kind).toBe("property_regex");
    expect(parse({ schema_version: 1, kind: "property_enum", class_key: "person", property_key: "status", values: ["active"] }).kind).toBe("property_enum");
    expect(parse({ schema_version: 1, kind: "conditional_required", class_key: "person", when: { property_key: "status", op: "eq", value: "active" }, required_property_keys: ["name"] }).kind).toBe("conditional_required");
    expect(parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", max: 5, unique: true }).kind).toBe("relation_cardinality");
    expect(parse({ schema_version: 1, kind: "fact_validity_non_overlap", class_key: "person" }).kind).toBe("fact_validity_non_overlap");
  });

  it("rejects bad schema_version, kind and non-object", () => {
    expectInvalid({ schema_version: 2, kind: "property_enum", class_key: "person", property_key: "status", values: ["a"] });
    expectInvalid({ schema_version: 1, kind: "ghost" });
    expectInvalid(null);
    expectInvalid("rule");
  });

  it("rejects malformed fields per kind", () => {
    expectInvalid({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "between", value: 1 });
    expectInvalid({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "eq" });
    expectInvalid({ schema_version: 1, kind: "property_range", class_key: "person", property_key: "age" });
    expectInvalid({ schema_version: 1, kind: "property_range", class_key: "person", property_key: "age", min: 10, max: 1 });
    expectInvalid({ schema_version: 1, kind: "property_regex", class_key: "person", property_key: "name", pattern: "[" });
    expectInvalid({ schema_version: 1, kind: "property_enum", class_key: "person", property_key: "status", values: [] });
    expectInvalid({ schema_version: 1, kind: "conditional_required", class_key: "person", when: { property_key: "status", op: "eq" }, required_property_keys: ["name"] });
    expectInvalid({ schema_version: 1, kind: "conditional_required", class_key: "person", when: { property_key: "status", op: "exists" }, required_property_keys: [] });
    expectInvalid({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows" });
    expectInvalid({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", min: -1 });
    expectInvalid({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", max: 0 });
    expectInvalid({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", min: 5, max: 2 });
  });
});

describe("validateRuleAgainstView references and value types", () => {
  it("accepts a rule whose refs and value types resolve", () => {
    const rule = parse({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "gte", value: 18 });
    expect(validateRuleAgainstView(rule, view())).toEqual([]);
  });

  it("flags unknown class/property/relation references", () => {
    const v = view();
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "property_enum", class_key: "ghost", property_key: "x", values: ["a"] }), v).map((e) => e.code)).toContain("unknown_class");
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "property_enum", class_key: "person", property_key: "ghost", values: ["a"] }), v).map((e) => e.code)).toContain("unknown_property");
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "ghost", max: 1 }), v).map((e) => e.code)).toContain("unknown_relation");
  });

  it("flags value-type and ordering incompatibility", () => {
    const v = view();
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "gte", value: "old" }), v).map((e) => e.code)).toContain("value_type_mismatch");
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "name", op: "gt", value: "a" }), v).map((e) => e.code)).toContain("invalid_op");
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "property_regex", class_key: "person", property_key: "age", pattern: "x" }), v).map((e) => e.code)).toContain("invalid_type");
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "property_range", class_key: "person", property_key: "name", min: 1 }), v).map((e) => e.code)).toContain("invalid_type");
    expect(validateRuleAgainstView(parse({ schema_version: 1, kind: "property_enum", class_key: "person", property_key: "status", values: ["ghost"] }), v).map((e) => e.code)).toContain("value_type_mismatch");
  });
});

describe("entityRuleViolations evaluation", () => {
  it("property_comparison blocks on violation and passes on match", () => {
    const rules = [resolved(parse({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "gte", value: 18 }))];
    expect(entityRuleViolations(rules, view(), "person", { age: 17 })).toHaveLength(1);
    expect(entityRuleViolations(rules, view(), "person", { age: 18 })).toHaveLength(0);
    // Empty values are not evaluated by comparison rules.
    expect(entityRuleViolations(rules, view(), "person", {})).toHaveLength(0);
  });

  it("applies to descendants of the target class", () => {
    const rules = [resolved(parse({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "gte", value: 18 }))];
    expect(entityRuleViolations(rules, view(), "employee", { age: 10 })).toHaveLength(1);
  });

  it("property_range honors inclusive boundaries", () => {
    const inclusive = [resolved(parse({ schema_version: 1, kind: "property_range", class_key: "person", property_key: "age", min: 0, max: 120 }))];
    expect(entityRuleViolations(inclusive, view(), "person", { age: 0 })).toHaveLength(0);
    expect(entityRuleViolations(inclusive, view(), "person", { age: 120 })).toHaveLength(0);
    expect(entityRuleViolations(inclusive, view(), "person", { age: 121 })).toHaveLength(1);
    const exclusive = [resolved(parse({ schema_version: 1, kind: "property_range", class_key: "person", property_key: "age", min: 0, max: 120, inclusive: false }))];
    expect(entityRuleViolations(exclusive, view(), "person", { age: 0 })).toHaveLength(1);
    expect(entityRuleViolations(exclusive, view(), "person", { age: 120 })).toHaveLength(1);
  });

  it("property_range compares time bounds", () => {
    const rules = [resolved(parse({ schema_version: 1, kind: "property_range", class_key: "person", property_key: "joined", min: "2020-01-01T00:00:00Z" }))];
    expect(entityRuleViolations(rules, view(), "person", { joined: "2019-01-01T00:00:00Z" })).toHaveLength(1);
    expect(entityRuleViolations(rules, view(), "person", { joined: "2021-01-01T00:00:00Z" })).toHaveLength(0);
  });

  it("property_regex and property_enum", () => {
    const regex = [resolved(parse({ schema_version: 1, kind: "property_regex", class_key: "person", property_key: "name", pattern: "^[A-Z]" }))];
    expect(entityRuleViolations(regex, view(), "person", { name: "alice" })).toHaveLength(1);
    expect(entityRuleViolations(regex, view(), "person", { name: "Alice" })).toHaveLength(0);
    const enumRule = [resolved(parse({ schema_version: 1, kind: "property_enum", class_key: "person", property_key: "status", values: ["active"] }))];
    expect(entityRuleViolations(enumRule, view(), "person", { status: "inactive" })).toHaveLength(1);
    expect(entityRuleViolations(enumRule, view(), "person", { status: "active" })).toHaveLength(0);
  });

  it("conditional_required triggers only when the condition holds", () => {
    const rules = [resolved(parse({ schema_version: 1, kind: "conditional_required", class_key: "person", when: { property_key: "status", op: "eq", value: "active" }, required_property_keys: ["name"] }))];
    expect(entityRuleViolations(rules, view(), "person", { status: "active" })).toHaveLength(1);
    expect(entityRuleViolations(rules, view(), "person", { status: "active", name: "Alice" })).toHaveLength(0);
    expect(entityRuleViolations(rules, view(), "person", { status: "inactive" })).toHaveLength(0);
    const exists = [resolved(parse({ schema_version: 1, kind: "conditional_required", class_key: "person", when: { property_key: "age", op: "exists" }, required_property_keys: ["name"] }))];
    expect(entityRuleViolations(exists, view(), "person", { age: 30 })).toHaveLength(1);
    expect(entityRuleViolations(exists, view(), "person", {})).toHaveLength(0);
  });

  it("warning severity is reported but distinguishable from error", () => {
    const rules = [resolved(parse({ schema_version: 1, kind: "property_comparison", class_key: "person", property_key: "age", op: "gte", value: 18 }), "warning")];
    const violations = entityRuleViolations(rules, view(), "person", { age: 10 });
    expect(violations).toHaveLength(1);
    expect(violations[0]!.severity).toBe("warning");
  });
});

describe("relationRuleViolations evaluation", () => {
  const rule = resolved(parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", max: 1, unique: true }));
  it("counts the edge being written toward max", () => {
    expect(relationRuleViolations([rule], "knows", { subjectEdgeCount: 1, duplicateExists: false })).toHaveLength(1);
    expect(relationRuleViolations([rule], "knows", { subjectEdgeCount: 0, duplicateExists: false })).toHaveLength(0);
  });
  it("unique forbids a second live edge for the same triple", () => {
    const uniqueOnly = resolved(parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", unique: true }));
    expect(relationRuleViolations([uniqueOnly], "knows", { subjectEdgeCount: 0, duplicateExists: true })).toHaveLength(1);
    expect(relationRuleViolations([uniqueOnly], "knows", { subjectEdgeCount: 0, duplicateExists: false })).toHaveLength(0);
  });
  it("min is a completeness target, never a write gate (writes toward min succeed)", () => {
    const minRule = resolved(parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", min: 2 }));
    expect(relationRuleViolations([minRule], "knows", { subjectEdgeCount: 0, duplicateExists: false })).toHaveLength(0);
    expect(relationRuleViolations([minRule], "knows", { subjectEdgeCount: 1, duplicateExists: false })).toHaveLength(0);
    // min combined with max/unique still only gates on max/unique.
    const combined = resolved(parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", min: 1, max: 1, unique: true }));
    expect(relationRuleViolations([combined], "knows", { subjectEdgeCount: 0, duplicateExists: false })).toHaveLength(0);
    expect(relationRuleViolations([combined], "knows", { subjectEdgeCount: 1, duplicateExists: false })).toHaveLength(1);
  });
  it("ignores rules for other relation keys", () => {
    expect(relationRuleViolations([rule], "other", { subjectEdgeCount: 5, duplicateExists: true })).toHaveLength(0);
  });
});

describe("relationRuleApplies endpoint scope", () => {
  const scoped = (patch: Record<string, unknown>): RelationCardinalityRule =>
    parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", max: 1, ...patch }) as RelationCardinalityRule;

  it("accepts the class itself and descendants on both endpoints", () => {
    const v = view();
    const rule = scoped({ subject_class_key: "person", object_class_key: "person" });
    expect(relationRuleApplies(v, rule, "person", "person")).toBe(true);
    expect(relationRuleApplies(v, rule, "employee", "employee")).toBe(true);
    expect(relationRuleApplies(v, rule, "employee", "person")).toBe(true);
  });

  it("rejects edges whose endpoints fall outside the rule scope", () => {
    const v = view();
    // person is an ancestor of employee, not a descendant: subject scope misses.
    expect(relationRuleApplies(v, scoped({ subject_class_key: "employee" }), "person", "person")).toBe(false);
    expect(relationRuleApplies(v, scoped({ object_class_key: "employee" }), "employee", "person")).toBe(false);
  });

  it("undefined scope accepts any class; a null endpoint only matches undefined scope", () => {
    const v = view();
    const any = scoped({});
    expect(relationRuleApplies(v, any, "person", "person")).toBe(true);
    expect(relationRuleApplies(v, any, null, null)).toBe(true);
    expect(relationRuleApplies(v, scoped({ subject_class_key: "person" }), null, "person")).toBe(false);
  });
});

describe("factRuleViolations evaluation", () => {
  const rule = resolved(parse({ schema_version: 1, kind: "fact_validity_non_overlap", class_key: "person" }));
  it("reports overlap only when supplied and scope matches", () => {
    expect(factRuleViolations([rule], view(), "person", "age", true)).toHaveLength(1);
    expect(factRuleViolations([rule], view(), "person", "age", false)).toHaveLength(0);
    expect(factRuleViolations([rule], view(), "organization", "age", true)).toHaveLength(0);
  });
  it("property scope narrows to the predicate", () => {
    const scoped = resolved(parse({ schema_version: 1, kind: "fact_validity_non_overlap", class_key: "person", property_key: "age" }));
    expect(factRuleViolations([scoped], view(), "person", "age", true)).toHaveLength(1);
    expect(factRuleViolations([scoped], view(), "person", "name", true)).toHaveLength(0);
  });
});

describe("resolved view v2 rules merge + v1 compatibility", () => {
  it("merges rules additively with provenance and deterministic order", () => {
    const r1 = parse({ schema_version: 1, kind: "property_enum", class_key: "person", property_key: "status", values: ["active"] });
    const r2 = parse({ schema_version: 1, kind: "relation_cardinality", relation_key: "knows", max: 3 });
    const merged = mergeOntologyLayers([
      layer(platform, {
        classes: [{ key: "person", name: "Person", description: "", properties: [{ key: "status", name: "status", type: "string", required: false, enumValues: null, isIdentifier: false }] }],
        relations: [{ key: "knows", name: "KNOWS", subjectClassKey: "person", objectClassKey: "person", matchWeight: 1, excludesMatching: false }],
        rules: [{ id: 5, severity: "error", rule: r1 }],
      }),
      layer(customer, { rules: [{ id: 2, severity: "warning", rule: r2 }] }),
    ]);
    expect(merged.schemaVersion).toBe(RESOLVED_ONTOLOGY_SCHEMA_VERSION);
    expect(merged.rules.map((r) => r.id)).toEqual([5, 2]);
    expect(merged.rules[0]!.inherited).toBe(true);
    expect(merged.rules[1]!.inherited).toBe(false);
    expect(merged.rules[0]!.source.ontologyVersionId).toBe(10);
  });

  it("fails closed on a rule referencing an absent class", () => {
    const bad = parse({ schema_version: 1, kind: "property_enum", class_key: "ghost", property_key: "x", values: ["a"] });
    expect(() => mergeOntologyLayers([layer(platform, { rules: [{ id: 1, severity: "error", rule: bad }] })]))
      .toThrowError(expect.objectContaining({ code: "ontology_conflict", status: 422 }));
  });

  it("accepts and normalizes a stored v1 snapshot without rewriting it", () => {
    const v1 = { schemaVersion: 1, classes: [], relations: [], members: [] };
    expect(isResolvedOntologyView(v1)).toBe(true);
    const normalized = normalizeResolvedOntologyView(v1);
    expect(normalized.schemaVersion).toBe(2);
    expect(normalized.rules).toEqual([]);
    // The original stored object is untouched.
    expect(v1).toEqual({ schemaVersion: 1, classes: [], relations: [], members: [] });
  });

  it("requires a rules array for v2 and rejects malformed views", () => {
    expect(isResolvedOntologyView({ schemaVersion: 2, classes: [], relations: [], members: [] })).toBe(false);
    expect(isResolvedOntologyView({ schemaVersion: 2, classes: [], relations: [], rules: [], members: [] })).toBe(true);
    expect(isResolvedOntologyView({ schemaVersion: 3, classes: [], relations: [], rules: [], members: [] })).toBe(false);
    expect(() => normalizeResolvedOntologyView({ schemaVersion: 9 })).toThrowError(
      expect.objectContaining({ code: "internal_error", status: 500 }),
    );
  });
});
