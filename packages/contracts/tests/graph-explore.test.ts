import { describe, expect, it } from "vitest";
import {
  graphBulkPreviewResponseSchema,
  graphBulkRequestSchema,
  graphBulkResponseSchema,
  graphExportDocumentSchema,
  graphNodePatchSchema,
  graphPathsRequestSchema,
  graphPathsResponseSchema,
  graphRelationPatchSchema,
  graphSubgraphRequestSchema,
} from "../src/index.js";

describe("graph paths request contract", () => {
  it("applies defaults and keeps the body strict", () => {
    expect(graphPathsRequestSchema.parse({ from: "e1", to: "e2" })).toEqual({
      from: "e1",
      to: "e2",
      max_depth: 3,
      limit: 5,
      direction: "both",
    });
    expect(graphPathsRequestSchema.safeParse({ from: "e1", to: "e2", extra: 1 }).success).toBe(false);
    expect(graphPathsRequestSchema.safeParse({ from: "", to: "e2" }).success).toBe(false);
  });

  it("bounds max_depth 1..5, limit 1..20 and direction", () => {
    for (const max_depth of [0, 6, 2.5]) {
      expect(graphPathsRequestSchema.safeParse({ from: "a", to: "b", max_depth }).success).toBe(false);
    }
    for (const limit of [0, 21]) {
      expect(graphPathsRequestSchema.safeParse({ from: "a", to: "b", limit }).success).toBe(false);
    }
    expect(graphPathsRequestSchema.parse({ from: "a", to: "b", max_depth: 5, limit: 20, direction: "in" }).direction).toBe("in");
    expect(graphPathsRequestSchema.safeParse({ from: "a", to: "b", direction: "sideways" }).success).toBe(false);
  });

  it("accepts nullable edge_type_id and ISO time axes", () => {
    const parsed = graphPathsRequestSchema.parse({
      from: "a",
      to: "b",
      edge_type_id: null,
      as_of: "2026-01-01T00:00:00Z",
      recorded_as_of: "2026-01-02T00:00:00Z",
    });
    expect(parsed.edge_type_id).toBeNull();
    expect(parsed.as_of).toBe("2026-01-01T00:00:00Z");
    expect(graphPathsRequestSchema.safeParse({ from: "a", to: "b", edge_type_id: 0 }).success).toBe(false);
    expect(graphPathsRequestSchema.safeParse({ from: "a", to: "b", as_of: "yesterday" }).success).toBe(false);
    expect(graphPathsRequestSchema.safeParse({ from: "a", to: "b", recorded_as_of: "nope" }).success).toBe(false);
  });

  it("validates the paths response shape", () => {
    expect(graphPathsResponseSchema.parse({ paths: [], truncated: false })).toEqual({ paths: [], truncated: false });
    expect(
      graphPathsResponseSchema.parse({
        paths: [{ nodes: [{ public_id: "e1" }], edges: [], length: 0 }],
        truncated: false,
      }).paths[0]?.length,
    ).toBe(0);
    expect(graphPathsResponseSchema.safeParse({ paths: [], truncated: false, extra: 1 }).success).toBe(false);
    expect(graphPathsResponseSchema.safeParse({ paths: [{ nodes: [], edges: [], length: -1 }], truncated: false }).success).toBe(false);
  });
});

describe("graph subgraph request contract", () => {
  it("applies defaults, bounds and unique non-empty starts", () => {
    expect(graphSubgraphRequestSchema.parse({ start_ids: ["e1"] })).toEqual({
      start_ids: ["e1"],
      depth: 1,
      direction: "both",
      limit: 200,
    });
    expect(graphSubgraphRequestSchema.safeParse({ start_ids: [] }).success).toBe(false);
    expect(graphSubgraphRequestSchema.safeParse({ start_ids: [""] }).success).toBe(false);
    expect(graphSubgraphRequestSchema.safeParse({ start_ids: ["e1", "e1"] }).success).toBe(false);
    expect(graphSubgraphRequestSchema.safeParse({ start_ids: Array.from({ length: 51 }, (_, i) => `e${i}`) }).success).toBe(false);
    for (const depth of [0, 4]) {
      expect(graphSubgraphRequestSchema.safeParse({ start_ids: ["e1"], depth }).success).toBe(false);
    }
    for (const limit of [0, 501]) {
      expect(graphSubgraphRequestSchema.safeParse({ start_ids: ["e1"], limit }).success).toBe(false);
    }
    expect(graphSubgraphRequestSchema.parse({ start_ids: ["e1"], tag_ids: [1, 2], depth: 3, limit: 500 }).tag_ids).toEqual([1, 2]);
    expect(graphSubgraphRequestSchema.safeParse({ start_ids: ["e1"], tag_ids: [0] }).success).toBe(false);
    expect(graphSubgraphRequestSchema.safeParse({ start_ids: ["e1"], extra: 1 }).success).toBe(false);
  });
});

describe("graph node/relation PATCH contracts", () => {
  it("extends node PATCH with class and visibility, strictly", () => {
    expect(graphNodePatchSchema.parse({ class: "Company", visibility: "restricted" })).toEqual({
      class: "Company",
      visibility: "restricted",
    });
    expect(graphNodePatchSchema.parse({ name: "N", aliases: ["A"] })).toEqual({ name: "N", aliases: ["A"] });
    expect(graphNodePatchSchema.safeParse({ class: "" }).success).toBe(false);
    expect(graphNodePatchSchema.safeParse({ class: "x".repeat(65) }).success).toBe(false);
    expect(graphNodePatchSchema.safeParse({ visibility: "public" }).success).toBe(false);
    expect(graphNodePatchSchema.safeParse({ tag_id: 3 }).success).toBe(false);
  });

  it("extends relation PATCH with visibility and ISO validity", () => {
    expect(graphRelationPatchSchema.parse({ visibility: "space", valid_to: null })).toEqual({
      visibility: "space",
      valid_to: null,
    });
    expect(graphRelationPatchSchema.parse({ type_id: 7, valid_from: "2026-01-01T00:00:00Z" }).type_id).toBe(7);
    expect(graphRelationPatchSchema.safeParse({ type_id: 0 }).success).toBe(false);
    expect(graphRelationPatchSchema.safeParse({ valid_from: "not-a-date" }).success).toBe(false);
    expect(graphRelationPatchSchema.safeParse({ visibility: "private" }).success).toBe(false);
    expect(graphRelationPatchSchema.safeParse({ subject: "e1" }).success).toBe(false);
  });
});

describe("graph bulk request contract", () => {
  const base = { op: "update_visibility", target_type: "entity", ids: ["e1"] } as const;

  it("accepts valid combos and rejects unsupported ones", () => {
    expect(graphBulkRequestSchema.parse({ ...base, patch: { visibility: "restricted" } }).patch).toEqual({ visibility: "restricted" });
    expect(graphBulkRequestSchema.parse({ op: "update_class", target_type: "entity", ids: ["e1"], patch: { class: "Company" } }).op).toBe("update_class");
    expect(graphBulkRequestSchema.parse({ op: "deprecate", target_type: "fact", ids: ["f1"] }).op).toBe("deprecate");
    expect(graphBulkRequestSchema.parse({ op: "delete", target_type: "event", ids: ["v1"], mode: "partial" }).mode).toBe("partial");
    // update_class only for entities, and requires patch.class.
    expect(graphBulkRequestSchema.safeParse({ op: "update_class", target_type: "relation", ids: ["r1"], patch: { class: "X" } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ op: "update_class", target_type: "entity", ids: ["e1"] }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ op: "update_class", target_type: "entity", ids: ["e1"], patch: { visibility: "space" } }).success).toBe(false);
    // update_visibility only for entity/relation, and requires patch.visibility.
    expect(graphBulkRequestSchema.safeParse({ ...base, target_type: "fact", patch: { visibility: "space" } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base, patch: { class: "X" } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base }).success).toBe(false);
    expect(graphBulkRequestSchema.parse({ ...base, target_type: "relation", patch: { visibility: "space" } }).target_type).toBe("relation");
    // deprecate/delete forbid patch; mode only "partial".
    expect(graphBulkRequestSchema.safeParse({ op: "deprecate", target_type: "entity", ids: ["e1"], patch: { visibility: "space" } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ op: "delete", target_type: "entity", ids: ["e1"], patch: {} }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base, patch: { visibility: "space" }, mode: "all" }).success).toBe(false);
  });

  it("bounds ids 1..200, unique and non-empty; strict bodies", () => {
    expect(graphBulkRequestSchema.safeParse({ ...base, ids: [], patch: { visibility: "space" } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base, ids: ["e1", "e1"], patch: { visibility: "space" } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base, ids: [""], patch: { visibility: "space" } }).success).toBe(false);
    const tooMany = Array.from({ length: 201 }, (_, i) => `e${i}`);
    expect(graphBulkRequestSchema.safeParse({ ...base, ids: tooMany, patch: { visibility: "space" } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base, patch: { visibility: "space", extra: 1 } }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base, patch: { visibility: "space" }, extra: 1 }).success).toBe(false);
    expect(graphBulkRequestSchema.safeParse({ ...base, op: "merge", patch: { visibility: "space" } }).success).toBe(false);
  });

  it("validates preview and execute response shapes", () => {
    const preview = {
      op: "delete",
      target_type: "entity",
      items: [
        { public_id: "e1", executable: true, code: null, message: null, affected: [] },
        {
          public_id: "e2",
          executable: false,
          code: "object_in_use",
          message: "referenced",
          affected: [{ target_type: "relation", public_id: "r1", reasons: ["relation"] }],
        },
      ],
    };
    expect(graphBulkPreviewResponseSchema.parse(preview)).toEqual(preview);
    expect(graphBulkPreviewResponseSchema.safeParse({ ...preview, extra: 1 }).success).toBe(false);
    const bulk = {
      succeeded: ["e1"],
      failed: [{ public_id: "e2", code: "conflict_state", message: "merged", affected: [] }],
    };
    expect(graphBulkResponseSchema.parse(bulk)).toEqual(bulk);
    expect(graphBulkResponseSchema.safeParse({ succeeded: [], failed: [{ public_id: "e2", code: "x", message: "m" }] }).success).toBe(false);
  });
});

describe("graph export document contract", () => {
  const document = {
    schema_version: 1,
    graph: { public_id: "g1", name: "Graph", description: "" },
    ontologies: {
      local: {
        tags: [{ key: "person", name: "Person", description: "", properties: [{ name: "age", type: "number", required: false }] }],
        edges: [{ name: "knows", source: "Person", target: "Person" }],
      },
      inherited_refs: [{ layer: "platform", ontology_public_id: "o1", version: 1, family_public_id: "fam1" }],
    },
    entities: [
      { public_id: "e1", class: "Person", class_key: "person", name: "Alice", properties: {}, visibility: "space", version: 1, aliases: ["Ali"] },
    ],
    relations: [
      { public_id: "r1", type: "knows", type_key: "knows", subject: "e1", object: "e1", properties: {}, valid_from: "2026-01-01T00:00:00Z", valid_to: null, visibility: "space", version: 1 },
    ],
    facts: [
      { public_id: "f1", subject: "e1", predicate: "age", value: { type: "number", value: 3 }, valid_from: "2026-01-01T00:00:00Z", valid_to: null, visibility: "space", version: 1 },
    ],
    events: [
      { public_id: "v1", subject: "e1", event_type: "joined", occurred_at: "2026-01-01T00:00:00Z", properties: {}, visibility: "space", version: 1 },
    ],
  };

  it("parses the full document and rejects drift", () => {
    expect(graphExportDocumentSchema.parse(document)).toEqual(document);
    expect(graphExportDocumentSchema.safeParse({ ...document, schema_version: 2 }).success).toBe(false);
    expect(graphExportDocumentSchema.safeParse({ ...document, extra: 1 }).success).toBe(false);
    expect(graphExportDocumentSchema.safeParse({ ...document, entities: [{ ...document.entities[0], id: 5 }] }).success).toBe(false);
    expect(graphExportDocumentSchema.safeParse({ ...document, relations: [{ ...document.relations[0], type_key: undefined }] }).success).toBe(false);
    // Legacy relations may carry a null type_key; edges may omit source/target.
    expect(graphExportDocumentSchema.parse({ ...document, relations: [{ ...document.relations[0], type_key: null }] }).relations[0]?.type_key).toBeNull();
    expect(graphExportDocumentSchema.parse({ ...document, ontologies: { ...document.ontologies, local: { tags: [], edges: [{ name: "knows" }] }, inherited_refs: [] } }).ontologies.inherited_refs).toEqual([]);
  });
});
