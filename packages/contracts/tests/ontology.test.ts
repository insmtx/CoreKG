import { describe, expect, it } from "vitest";
import {
  ontologyBindingHistoryEntrySchema,
  ontologyClassCreateSchema,
  ontologyCreateSchema,
  ontologyDetailSchema,
  ontologyEffectiveViewSchema,
  ontologyGraphViewResponseSchema,
  ontologyImpactSchema,
  ontologyListResponseSchema,
  ontologyRuleCreateSchema,
  ontologyRuleDslSchema,
  ontologyUpdateSchema,
  ontologyValidateResponseSchema,
} from "../src/api/ontology.js";

const source = {
  layer: "industry",
  version: 1,
  ontology_public_id: "ont900000001",
  family_public_id: "fam900000001",
};

describe("ontology management contracts", () => {
  it("accepts every rule DSL kind and rejects unknown kinds/fields", () => {
    const rules = [
      { schema_version: 1, kind: "property_comparison", class_key: "bank", property_key: "name", op: "eq", value: "Acme" },
      { schema_version: 1, kind: "property_range", class_key: "bank", property_key: "age", min: 0, max: 150 },
      { schema_version: 1, kind: "property_regex", class_key: "bank", property_key: "name", pattern: "^[A-Z]", flags: "i" },
      { schema_version: 1, kind: "property_enum", class_key: "bank", property_key: "name", values: ["a", "b"] },
      {
        schema_version: 1, kind: "conditional_required", class_key: "bank",
        when: { property_key: "kind", op: "eq", value: "retail" },
        required_property_keys: ["branch"],
      },
      { schema_version: 1, kind: "relation_cardinality", relation_key: "issues", max: 1, unique: true },
      { schema_version: 1, kind: "fact_validity_non_overlap", class_key: "bank_account", property_key: "number" },
      { schema_version: 1, kind: "fact_validity_non_overlap" },
    ];
    for (const rule of rules) {
      expect(ontologyRuleDslSchema.safeParse(rule).success).toBe(true);
    }
    expect(ontologyRuleDslSchema.safeParse({ schema_version: 1, kind: "unknown_kind" }).success).toBe(false);
    expect(ontologyRuleDslSchema.safeParse({ ...rules[0], extra: true }).success).toBe(false);
    // Range bounds may be negative (e.g. temperatures); cardinality counts may not.
    expect(ontologyRuleDslSchema.safeParse({ ...rules[1], min: -1 }).success).toBe(true);
    expect(ontologyRuleDslSchema.safeParse({ ...rules[5], min: -1 }).success).toBe(false);
    expect(ontologyRuleDslSchema.safeParse({ ...rules[5], max: 0 }).success).toBe(false);
    expect(ontologyRuleDslSchema.safeParse({ ...rules[3], values: [] }).success).toBe(false);
    expect(ontologyRuleDslSchema.safeParse({ ...rules[5], min: 1, max: 2, unique: false, extra: 1 }).success).toBe(false);
  });

  it("validates create/update bodies strictly", () => {
    expect(ontologyCreateSchema.safeParse({ name: "finance ext", parent_family_id: "fam900000001" }).success).toBe(true);
    expect(ontologyCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(ontologyCreateSchema.safeParse({ name: "x", layer: "industry" }).success).toBe(true);
    expect(ontologyCreateSchema.safeParse({ name: "x", layer: "unknown" }).success).toBe(false);
    expect(ontologyCreateSchema.safeParse({ name: "x", unexpected: 1 }).success).toBe(false);
    expect(ontologyUpdateSchema.safeParse({ parent_family_id: null }).success).toBe(true);
    expect(ontologyUpdateSchema.safeParse({}).success).toBe(true);
    expect(ontologyClassCreateSchema.safeParse({
      name: "Customer",
      properties: [{ name: "age", type: "number", required: false }],
    }).success).toBe(true);
    expect(ontologyClassCreateSchema.safeParse({
      name: "Customer",
      properties: [{ name: "age", type: "decimal", required: false }],
    }).success).toBe(false);
    expect(ontologyRuleCreateSchema.safeParse({ severity: "warning", rule: rules0() }).success).toBe(true);
    expect(ontologyRuleCreateSchema.safeParse({ severity: "fatal", rule: rules0() }).success).toBe(false);
  });

  it("validates the detail response with numeric child ids and provenance", () => {
    const detail = {
      public_id: "ont1",
      layer: "customer",
      name: "finance ext",
      description: "",
      version: 2,
      status: "draft",
      published_at: null,
      family: { public_id: "fam1", layer: "customer", name: "finance ext", description: "" },
      parent_family: { public_id: "fam900000001", layer: "industry", name: "finance", description: "" },
      version_chain: [
        { public_id: "ont0", version: 1, status: "published" },
        { public_id: "ont1", version: 2, status: "draft" },
      ],
      classes: [{
        id: 12,
        key: "bank",
        name: "Bank",
        description: "",
        parent_id: null,
        parent_key: null,
        deprecated: false,
        inherited: true,
        source,
        properties: [{ id: 30, key: "name", name: "name", type: "string", required: true, enum_values: null, is_identifier: false }],
      }],
      relations: [{
        id: 40, key: "issues", name: "ISSUES",
        subject_class_key: "bank", object_class_key: "bank_account",
        match_weight: 1, excludes_matching: false, inherited: true, source,
      }],
      rules: [{ id: 50, severity: "error", rule: rules0(), inherited: false, source }],
    };
    expect(ontologyDetailSchema.safeParse(detail).success).toBe(true);
    expect(ontologyDetailSchema.safeParse({ ...detail, classes: [{ ...detail.classes[0], id: "12" }] }).success).toBe(false);
    expect(ontologyDetailSchema.safeParse({ ...detail, published_at: 123 }).success).toBe(false);
  });

  it("validates list, impact and validate responses", () => {
    expect(ontologyListResponseSchema.safeParse({
      items: [{
        public_id: "ont1", layer: "customer", name: "x", version: 1, status: "draft",
        family_public_id: "fam1", parent_family_public_id: null, class_count: 0, relation_count: 0,
      }],
    }).success).toBe(true);
    const impact = {
      blocked: true,
      blockers: [{ kind: "rule_violation", key: "50", count: 1, sample: ["ent1"], rule_id: 50, rule_kind: "property_range", object_type: "entity" }],
      affected: { entity_count: 1, relation_count: 0, fact_count: 0, event_count: 0, samples: { entities: ["ent1"], relations: [], facts: [], events: [] } },
    };
    expect(ontologyImpactSchema.safeParse(impact).success).toBe(true);
    expect(ontologyImpactSchema.safeParse({ ...impact, blockers: [{ kind: "not_a_kind", key: "k", count: 0, sample: [] }] }).success).toBe(false);
    expect(ontologyValidateResponseSchema.safeParse({
      valid: false,
      errors: [{ code: "unknown_class", message: "missing", path: "rules.50.class_key" }],
      warnings: [],
      impact,
    }).success).toBe(true);
    expect(ontologyValidateResponseSchema.safeParse({ valid: true, errors: [], warnings: [], impact: null }).success).toBe(true);
  });
});

function rules0() {
  return { schema_version: 1, kind: "property_comparison", class_key: "bank", property_key: "name", op: "ne", value: "" };
}

describe("graph effective ontology view contracts (task 2.2)", () => {
  const viewSource = {
    layer: "industry",
    version: 1,
    ontology_public_id: "ont900000001",
    family_public_id: "fam900000001",
  };
  const localSource = { ...viewSource, layer: "customer", ontology_public_id: "ontLocal", family_public_id: null };

  function currentView() {
    return {
      eov_public_id: "eov1",
      content_hash: "hash-1",
      schema_version: 2,
      created_at: "2026-01-01T00:00:00.000Z",
      members: [{ layer: "industry", version: 1, ontology_public_id: "ont900000001", family_public_id: "fam900000001" }],
      classes: [{
        key: "bank", name: "Bank", description: "", parent_key: null,
        deprecated: false, inherited: true, source: viewSource,
        properties: [{
          key: "name", name: "name", type: "string", required: true,
          enum_values: null, is_identifier: false, source: viewSource,
        }],
      }, {
        key: "project", name: "Project", description: "", parent_key: null,
        deprecated: false, inherited: false, source: localSource, properties: [],
      }],
      relations: [{
        key: "issues", name: "ISSUES", subject_class_key: "bank", object_class_key: null,
        match_weight: 1, excludes_matching: false, inherited: true, source: viewSource,
      }],
      rules: [{ id: 50, severity: "error", rule: rules0(), inherited: true, source: viewSource }],
    };
  }

  it("accepts the full graph view response with public provenance only", () => {
    const response = {
      current: currentView(),
      history: [
        { change_kind: "upgrade", from_eov_public_id: "eov0", to_eov_public_id: "eov1", reason: "because", created_at: "2026-01-02T00:00:00.000Z" },
        { change_kind: "initial", from_eov_public_id: null, to_eov_public_id: "eov0", reason: null, created_at: "2026-01-01T00:00:00.000Z" },
      ],
    };
    expect(ontologyGraphViewResponseSchema.safeParse(response).success).toBe(true);
  });

  it("rejects internal ids, wrong types and unknown change kinds", () => {
    const current = currentView();
    // Internal numeric EOV/version ids must never leak into the view.
    expect(ontologyEffectiveViewSchema.safeParse({ ...current, eov_public_id: 42 }).success).toBe(false);
    expect(ontologyEffectiveViewSchema.safeParse({ ...current, schema_version: "2" }).success).toBe(false);
    expect(ontologyEffectiveViewSchema.safeParse({
      ...current,
      members: [{ layer: "industry", version: 1, ontology_public_id: "ont1" }],
    }).success).toBe(false);
    expect(ontologyEffectiveViewSchema.safeParse({
      ...current,
      classes: [{ ...current.classes[0], parent_key: undefined }],
    }).success).toBe(false);
    expect(ontologyEffectiveViewSchema.safeParse({
      ...current,
      rules: [{ ...current.rules[0], id: "50" }],
    }).success).toBe(false);
    expect(ontologyBindingHistoryEntrySchema.safeParse({
      change_kind: "deleted", from_eov_public_id: null, to_eov_public_id: "eov1", reason: null, created_at: "2026-01-01T00:00:00.000Z",
    }).success).toBe(false);
    expect(ontologyBindingHistoryEntrySchema.safeParse({
      change_kind: "rollback", from_eov_public_id: "eov1", to_eov_public_id: "eov0", reason: null, created_at: "2026-01-01T00:00:00.000Z",
    }).success).toBe(true);
    expect(ontologyGraphViewResponseSchema.safeParse({ current: null, history: [] }).success).toBe(false);
  });
});