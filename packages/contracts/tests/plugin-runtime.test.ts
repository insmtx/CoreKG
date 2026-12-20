import { describe, expect, it } from "vitest";
import {
  PLUGIN_RUNTIME_SCOPES,
  pluginCollectionCreateSchema,
  pluginCollectionListResponseSchema,
  pluginCollectionResponseSchema,
  pluginDeletedResponseSchema,
  pluginFileResponseSchema,
  pluginQuerySourceCapabilitySchema,
  pluginQuerySourceListResponseSchema,
  pluginQuerySourceRemovedResponseSchema,
  pluginRecordQueryResponseSchema,
  pluginRecordQuerySchema,
  pluginRecordResponseSchema,
  pluginRecordWriteSchema,
  pluginServiceRegisterSchema,
  pluginTokenIssueResponseSchema,
  pluginTokenIssueSchema,
} from "../src/index.js";

describe("plugin runtime contracts", () => {
  it("publishes the four runtime scopes", () => {
    expect(PLUGIN_RUNTIME_SCOPES).toEqual([
      "storage:read",
      "storage:write",
      "query:register",
      "query:execute",
    ]);
  });

  it("validates service registration and rejects bad endpoints", () => {
    expect(
      pluginServiceRegisterSchema.safeParse({
        endpoint: "https://plugin.example.com/api",
        plugin_version: "1.0.0",
      }).success,
    ).toBe(true);
    expect(
      pluginServiceRegisterSchema.safeParse({
        endpoint: "http://localhost:9/api",
        plugin_version: "1.0.0",
        capabilities: { query_source: {} },
      }).success,
    ).toBe(true);
    for (const endpoint of [
      "ftp://x.io/api",
      "not a url",
      "https://user:pass@x.io/api",
      "https://".concat("x".repeat(2048)),
    ]) {
      expect(
        pluginServiceRegisterSchema.safeParse({ endpoint, plugin_version: "1" }).success,
        endpoint.slice(0, 20),
      ).toBe(false);
    }
    expect(
      pluginServiceRegisterSchema.safeParse({ endpoint: "https://x.io", plugin_version: "" })
        .success,
    ).toBe(false);
    expect(
      pluginServiceRegisterSchema.safeParse({ endpoint: "https://x.io", plugin_version: "1", extra: 1 })
        .success,
    ).toBe(false);
  });

  it("validates token issue requests and rejects bad scopes/expiry", () => {
    expect(pluginTokenIssueSchema.safeParse({ scopes: ["storage:read"] }).success).toBe(true);
    expect(
      pluginTokenIssueSchema.safeParse({
        scopes: ["storage:read", "query:execute"],
        expires_in_days: 90,
        rotate: true,
      }).success,
    ).toBe(true);
    expect(pluginTokenIssueSchema.safeParse({ scopes: ["storage:admin"] }).success).toBe(false);
    expect(pluginTokenIssueSchema.safeParse({ scopes: [] }).success).toBe(false);
    expect(pluginTokenIssueSchema.safeParse({ scopes: ["storage:read", "storage:read"] }).success).toBe(
      false,
    );
    expect(pluginTokenIssueSchema.safeParse({ scopes: PLUGIN_RUNTIME_SCOPES }).success).toBe(true);
    for (const days of [0, 366, 1.5]) {
      expect(pluginTokenIssueSchema.safeParse({ scopes: ["storage:read"], expires_in_days: days }).success, String(days)).toBe(
        false,
      );
    }
    expect(pluginTokenIssueSchema.safeParse({ scopes: ["storage:read"], rotate: "yes" }).success).toBe(
      false,
    );
  });

  it("validates the token issue response", () => {
    const issued = {
      token: "ckp_" + "x".repeat(43),
      token_id: "tok123",
      expires_at: "2027-03-20T00:00:00.000Z",
      scopes: ["storage:read"],
    };
    expect(pluginTokenIssueResponseSchema.safeParse(issued).success).toBe(true);
    expect(pluginTokenIssueResponseSchema.safeParse({ ...issued, expires_at: "tomorrow" }).success).toBe(
      false,
    );
    expect(pluginTokenIssueResponseSchema.safeParse({ ...issued, token_hash: "abc" }).success).toBe(
      false,
    );
  });

  it("validates collection create and rejects bad names/fields", () => {
    expect(
      pluginCollectionCreateSchema.safeParse({ name: "orders", indexed_fields: [] }).success,
    ).toBe(true);
    expect(
      pluginCollectionCreateSchema.safeParse({
        name: "orders_v2",
        indexed_fields: ["sku", "created_at"],
        quota_records: 100,
        quota_bytes: 4096,
      }).success,
    ).toBe(true);
    for (const name of ["1orders", "_orders", "or ders", "x".repeat(65), ""]) {
      expect(pluginCollectionCreateSchema.safeParse({ name, indexed_fields: [] }).success, name).toBe(
        false,
      );
    }
    for (const field of ["1a", "a-b", "", "a b", "x".repeat(65)]) {
      expect(
        pluginCollectionCreateSchema.safeParse({ name: "c", indexed_fields: [field] }).success,
        field,
      ).toBe(false);
    }
    expect(
      pluginCollectionCreateSchema.safeParse({
        name: "c",
        indexed_fields: ["x".repeat(64)].concat(Array.from({ length: 16 }, (_, i) => `f${i}`)),
      }).success,
    ).toBe(false);
    expect(
      pluginCollectionCreateSchema.safeParse({ name: "c", indexed_fields: Array.from({ length: 16 }, (_, i) => `f${i}`) })
        .success,
    ).toBe(true);
    expect(
      pluginCollectionCreateSchema.safeParse({ name: "c", indexed_fields: ["a", "a"] }).success,
    ).toBe(false);
    expect(pluginCollectionCreateSchema.safeParse({ name: "c", indexed_fields: [], quota_records: 0 }).success).toBe(
      false,
    );
    expect(pluginCollectionCreateSchema.safeParse({ name: "c", indexed_fields: [], quota_bytes: -1 }).success).toBe(
      false,
    );
  });

  it("validates collection responses without internal ids", () => {
    const collection = {
      id: "col123",
      name: "orders",
      indexed_fields: ["sku"],
      quota_records: 100,
      quota_bytes: 4096,
      created_at: "2026-12-20T00:00:00.000Z",
      updated_at: "2026-12-20T00:00:00.000Z",
    };
    expect(pluginCollectionResponseSchema.safeParse(collection).success).toBe(true);
    expect(pluginCollectionResponseSchema.safeParse({ ...collection, quota_records: null }).success).toBe(
      false,
    );
    expect(pluginCollectionResponseSchema.safeParse({ ...collection, plugin_key: "acme.x" }).success).toBe(
      false,
    );
    expect(pluginCollectionListResponseSchema.safeParse({ items: [collection] }).success).toBe(true);
  });

  it("validates record write and response shapes", () => {
    expect(pluginRecordWriteSchema.safeParse({ data: { sku: "a", n: 1 } }).success).toBe(true);
    expect(pluginRecordWriteSchema.safeParse({ data: "nope" }).success).toBe(false);
    expect(pluginRecordWriteSchema.safeParse({ data: {}, extra: 1 }).success).toBe(false);
    const record = {
      id: "rec123",
      collection_id: "col123",
      data: { sku: "a" },
      created_at: "2026-12-20T00:00:00.000Z",
      updated_at: "2026-12-20T00:00:00.000Z",
    };
    expect(pluginRecordResponseSchema.safeParse(record).success).toBe(true);
    expect(pluginRecordResponseSchema.safeParse({ ...record, storage_uri: "s3://x" }).success).toBe(
      false,
    );
  });

  it("validates record queries with bounds and defaults", () => {
    const parsed = pluginRecordQuerySchema.parse({});
    expect(parsed.limit).toBe(50);
    expect(parsed.offset).toBe(0);
    expect(
      pluginRecordQuerySchema.safeParse({
        where: [
          { field: "sku", op: "eq", value: "a" },
          { field: "created_at", op: "gte", value: 1 },
          { field: "price", op: "lte", value: 9.5 },
        ],
        limit: 100,
        offset: 0,
      }).success,
    ).toBe(true);
    expect(pluginRecordQuerySchema.safeParse({ where: [{ field: "sku", op: "like", value: "a" }] }).success).toBe(
      false,
    );
    expect(pluginRecordQuerySchema.safeParse({ where: [{ field: "1sku", op: "eq", value: "a" }] }).success).toBe(
      false,
    );
    expect(
      pluginRecordQuerySchema.safeParse({
        where: Array.from({ length: 17 }, (_, i) => ({ field: `f${i}`, op: "eq", value: 1 })),
      }).success,
    ).toBe(false);
    for (const limit of [0, 101, 1.5]) {
      expect(pluginRecordQuerySchema.safeParse({ limit }).success, String(limit)).toBe(false);
    }
    expect(pluginRecordQuerySchema.safeParse({ offset: -1 }).success).toBe(false);
    expect(
      pluginRecordQueryResponseSchema.safeParse({ items: [], limit: 50, offset: 0, next_offset: null })
        .success,
    ).toBe(true);
    expect(
      pluginRecordQueryResponseSchema.safeParse({ items: [], limit: 50, offset: 0, next_offset: 50 })
        .success,
    ).toBe(true);
    expect(
      pluginRecordQueryResponseSchema.safeParse({ items: [], limit: 50, offset: 0 }).success,
    ).toBe(false);
  });

  it("reuses the public file response without the object locator", () => {
    const file = {
      id: "abc123def456",
      filename: "a.json",
      mime_type: "application/json",
      media_kind: "text",
      size_bytes: 12,
      sensitivity: "internal",
      status: "active",
      created_at: "2026-12-20T00:00:00.000Z",
    };
    expect(pluginFileResponseSchema.safeParse(file).success).toBe(true);
    expect(pluginFileResponseSchema.safeParse({ ...file, storage_uri: "file:///x" }).success).toBe(
      false,
    );
  });

  it("validates query source capability declarations", () => {
    const capability = {
      name: "orders.search",
      description: "search orders",
      input_schema: { type: "object" },
      limits: { max_rows: 100, timeout_ms: 5000, max_bytes: 1048576 },
    };
    expect(pluginQuerySourceCapabilitySchema.safeParse(capability).success).toBe(true);
    expect(
      pluginQuerySourceCapabilitySchema.safeParse({ name: "s", input_schema: {} }).success,
    ).toBe(true);
    expect(pluginQuerySourceCapabilitySchema.safeParse({ name: "1bad", input_schema: {} }).success).toBe(
      false,
    );
    expect(pluginQuerySourceCapabilitySchema.safeParse({ name: "bad name", input_schema: {} }).success).toBe(
      false,
    );
    expect(pluginQuerySourceCapabilitySchema.safeParse({ name: "s" }).success).toBe(false);
    expect(pluginQuerySourceCapabilitySchema.safeParse({ ...capability, token: "x" }).success).toBe(
      false,
    );
    for (const limits of [
      { max_rows: 0 },
      { max_rows: 10001 },
      { timeout_ms: 99 },
      { timeout_ms: 120001 },
      { max_bytes: 0 },
      { max_bytes: 10485761 },
      { unknown: 1 },
    ]) {
      expect(
        pluginQuerySourceCapabilitySchema.safeParse({ name: "s", input_schema: {}, limits }).success,
        JSON.stringify(limits),
      ).toBe(false);
    }
    expect(pluginQuerySourceListResponseSchema.safeParse({ items: [capability] }).success).toBe(true);
  });

  it("validates delete responses", () => {
    expect(pluginDeletedResponseSchema.safeParse({ id: "abc", deleted: true }).success).toBe(true);
    expect(pluginDeletedResponseSchema.safeParse({ id: "abc", deleted: false }).success).toBe(false);
    expect(pluginQuerySourceRemovedResponseSchema.safeParse({ removed: true }).success).toBe(true);
    expect(pluginQuerySourceRemovedResponseSchema.safeParse({ removed: false }).success).toBe(false);
  });
});
