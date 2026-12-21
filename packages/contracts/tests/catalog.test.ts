import { describe, expect, it } from "vitest";
import {
  CATALOG_ASSET_TYPES,
  DATA_CLASSES,
  RETENTION_DELETE_MODES,
  catalogAssetListQuerySchema,
  catalogAssetResponseSchema,
  catalogLineageResponseSchema,
  retentionPolicyResponseSchema,
  retentionPolicyUpdateSchema,
} from "../src/index.js";

describe("catalog contracts", () => {
  it("mirrors the domain enums", () => {
    expect(CATALOG_ASSET_TYPES).toEqual([
      "document",
      "external_table",
      "plugin_collection",
      "file_bundle",
      "corpus",
      "memory_space",
      "query_source",
      "saved_query_result",
    ]);
    expect(RETENTION_DELETE_MODES).toEqual(["soft_then_purge", "tombstone_only"]);
    expect(DATA_CLASSES).toHaveLength(13);
  });

  it("validates asset list queries and rejects unknown asset types", () => {
    expect(catalogAssetListQuerySchema.safeParse({}).success).toBe(true);
    expect(
      catalogAssetListQuerySchema.safeParse({
        namespace_id: "ns1",
        type: "document",
        limit: "50",
        offset: "0",
      }).success,
    ).toBe(true);
    expect(catalogAssetListQuerySchema.safeParse({ type: "banana" }).success).toBe(false);
    expect(catalogAssetListQuerySchema.safeParse({ type: "catalog_asset" }).success).toBe(false);
    expect(catalogAssetListQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(catalogAssetListQuerySchema.safeParse({ offset: -1 }).success).toBe(false);
  });

  it("describes asset responses in snake_case without storage_uri", () => {
    expect("storage_uri" in catalogAssetResponseSchema.shape).toBe(false);
    expect(
      catalogAssetResponseSchema.safeParse({
        id: "cat_01",
        namespace_id: "ns1",
        asset_type: "document",
        owner_module: "document",
        owner_key: "doc_01",
        display_name: "Spec",
        description: null,
        sensitivity: "internal",
        retention_class: "document",
        status: "active",
        created_at: "2026-12-20T00:00:00.000Z",
        updated_at: "2026-12-20T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      catalogAssetResponseSchema.safeParse({
        id: "cat_01",
        namespace_id: null,
        asset_type: "not_a_type",
        owner_module: "document",
        owner_key: "doc_01",
        display_name: null,
        description: null,
        sensitivity: "internal",
        retention_class: "document",
        status: "active",
        created_at: "2026-12-20T00:00:00.000Z",
        updated_at: "2026-12-20T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });

  it("describes lineage responses with public ids only", () => {
    expect(
      catalogLineageResponseSchema.safeParse({
        root_id: "cat_02",
        nodes: [
          {
            id: "cat_01",
            asset_type: "document",
            display_name: null,
            sensitivity: "public",
            status: "active",
          },
          {
            id: "cat_02",
            asset_type: "corpus",
            display_name: "corpus",
            sensitivity: "confidential",
            status: "active",
          },
        ],
        edges: [
          {
            from_asset_id: "cat_01",
            to_asset_id: "cat_02",
            relation: "indexed_from",
            detail: { run_id: "7" },
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      catalogLineageResponseSchema.safeParse({
        root_id: "cat_02",
        nodes: [],
        edges: [{ from_asset_id: 1, to_asset_id: 2, relation: "references", detail: {} }],
      }).success,
    ).toBe(false);
    expect(
      catalogLineageResponseSchema.safeParse({
        root_id: "cat_02",
        nodes: [],
        edges: [
          { from_asset_id: "a", to_asset_id: "b", relation: "joins_with", detail: {} },
        ],
      }).success,
    ).toBe(false);
  });

  it("requires positive integer retain_days and known delete modes in retention updates", () => {
    expect(
      retentionPolicyUpdateSchema.safeParse({
        data_class: "document",
        retain_days: 30,
        delete_mode: "soft_then_purge",
      }).success,
    ).toBe(true);
    for (const retainDays of [0, -5, 1.5, "30"]) {
      expect(
        retentionPolicyUpdateSchema.safeParse({
          data_class: "document",
          retain_days: retainDays,
          delete_mode: "tombstone_only",
        }).success,
      ).toBe(false);
    }
    for (const deleteMode of ["hard_delete", "purge_now", "SOFT_THEN_PURGE"]) {
      expect(
        retentionPolicyUpdateSchema.safeParse({
          data_class: "audit",
          retain_days: 10,
          delete_mode: deleteMode,
        }).success,
      ).toBe(false);
    }
    expect(
      retentionPolicyUpdateSchema.safeParse({
        data_class: "not_a_class",
        retain_days: 10,
        delete_mode: "tombstone_only",
      }).success,
    ).toBe(false);
    expect(
      retentionPolicyUpdateSchema.safeParse({ retain_days: 10, delete_mode: "tombstone_only" })
        .success,
    ).toBe(false);
  });

  it("describes resolved retention with provenance", () => {
    expect(
      retentionPolicyResponseSchema.safeParse({
        data_class: "query_record",
        retain_days: 90,
        delete_mode: "soft_then_purge",
        source: "platform",
      }).success,
    ).toBe(true);
    expect(
      retentionPolicyResponseSchema.safeParse({
        data_class: "query_record",
        retain_days: 90,
        delete_mode: "soft_then_purge",
        source: "universe",
      }).success,
    ).toBe(false);
  });
});
