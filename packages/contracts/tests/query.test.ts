import { describe, expect, it } from "vitest";
import {
  QUERY_MAX_RESULT_BYTES,
  QUERY_SOURCE_KINDS,
  queryRunListResponseSchema,
  queryRunResponseSchema,
  queryRunSchema,
  querySaveResponseSchema,
  querySaveSchema,
  querySourceRegisterSchema,
  querySourceResponseSchema,
} from "../src/index.js";

describe("query contracts", () => {
  it("exposes the exact 7 source kinds", () => {
    expect(QUERY_SOURCE_KINDS).toEqual([
      "internal_knowledge",
      "internal_memory",
      "database_connection",
      "object_files",
      "olap",
      "saas_api",
      "plugin",
    ]);
  });

  it("validates the source register request", () => {
    expect(
      querySourceRegisterSchema.parse({
        source_kind: "saas_api",
        owner_module: "query",
        owner_key: "acme.crm",
        display_name: "ACME CRM",
        capabilities: { endpoint: "https://api.acme.example" },
      }).source_kind,
    ).toBe("saas_api");
    expect(querySourceRegisterSchema.parse({
      source_kind: "plugin",
      owner_module: "query",
      owner_key: "acme.search",
      display_name: "Search",
    })).not.toHaveProperty("capabilities");
    expect(() =>
      querySourceRegisterSchema.parse({
        source_kind: "spreadsheet",
        owner_module: "query",
        owner_key: "k",
        display_name: "x",
      }),
    ).toThrow();
    expect(() => querySourceRegisterSchema.parse({
      source_kind: "olap",
      owner_module: "q".repeat(65),
      owner_key: "k",
      display_name: "x",
    })).toThrow();
    expect(() => querySourceRegisterSchema.parse({
      source_kind: "olap",
      owner_module: "q",
      owner_key: "k",
      display_name: "x",
      sql: "drop table",
    })).toThrow();
  });

  it("validates the source response shape", () => {
    expect(
      querySourceResponseSchema.parse({
        id: "qs_01h8",
        source_kind: "internal_knowledge",
        owner_module: "retrieval",
        owner_key: "builtin",
        display_name: "Knowledge base",
        capabilities: {},
        status: "active",
        created_at: "2026-12-20T00:00:00.000Z",
        updated_at: "2026-12-20T00:00:00.000Z",
      }),
    ).not.toHaveProperty("org_id");
    expect(() => querySourceResponseSchema.parse({
      id: "qs_01h8",
      source_kind: "internal_knowledge",
      owner_module: "retrieval",
      owner_key: "builtin",
      display_name: "KB",
      capabilities: {},
      status: "active",
      created_at: "x",
      updated_at: "x",
      org_id: "3",
    })).toThrow();
  });

  it("accepts single/aggregate run requests", () => {
    expect(
      queryRunSchema.parse({ mode: "single", targets: [{ source_id: "qs_1", query: "select 1" }] }).mode,
    ).toBe("single");
    expect(
      queryRunSchema.parse({
        mode: "aggregate",
        agent_id: "ag_1",
        targets: Array.from({ length: 8 }, (_, i) => ({ source_id: `qs_${i}` })),
      }).targets,
    ).toHaveLength(8);
  });

  it("rejects invalid run requests", () => {
    expect(() => queryRunSchema.parse({ mode: "single", targets: [
      { source_id: "qs_1" },
      { source_id: "qs_2" },
    ] })).toThrow();
    expect(() => queryRunSchema.parse({ mode: "aggregate", targets: [] })).toThrow();
    expect(() => queryRunSchema.parse({ mode: "aggregate", targets:
      Array.from({ length: 9 }, (_, i) => ({ source_id: `qs_${i}` })) })).toThrow();
    expect(() => queryRunSchema.parse({ mode: "single", targets: [
      { source_id: "qs_1", query: "x".repeat(131_073) },
    ] })).toThrow();
    expect(() => queryRunSchema.parse({ mode: "single", targets: [
      { source_id: "qs_1", params: Array.from({ length: 257 }, () => 1) },
    ] })).toThrow();
    expect(() => queryRunSchema.parse({ mode: "single", agent_id: "", targets: [
      { source_id: "qs_1" },
    ] })).toThrow();
  });

  it("validates the run response without SQL/params/internal ids", () => {
    const response = {
      run_id: "qr_01h8",
      status: "failed",
      items: [
        {
          source_id: "qs_1",
          status: "succeeded",
          columns: ["id", "name"],
          rows: [["1", null]],
          row_count: 1,
          bytes_returned: 32,
          truncated: false,
          elapsed_ms: 12,
        },
        { source_id: "qs_2", status: "failed", error_code: "query_timeout" },
      ],
      elapsed_ms: 15_000,
    };
    expect(queryRunResponseSchema.parse(response)).toEqual(response);
    expect(() => queryRunResponseSchema.parse({
      ...response,
      items: [{ source_id: "qs_1", status: "succeeded", sql: "select 1" }],
    })).toThrow();
  });

  it("validates save requests against shape and byte limits", () => {
    expect(
      querySaveSchema.parse({
        title: "Q4 report",
        columns: ["region", "amount"],
        rows: [["north", "10"], ["south", null]],
      }).rows,
    ).toHaveLength(2);
    expect(querySaveSchema.parse({ title: "empty", columns: ["a"], rows: [] }).rows).toEqual([]);
    expect(() => querySaveSchema.parse({
      title: "wide",
      columns: ["a", "b"],
      rows: [["only-one"]],
    })).toThrow();
    expect(() => querySaveSchema.parse({
      title: "many columns",
      columns: Array.from({ length: 129 }, (_, i) => `c${i}`),
      rows: [],
    })).toThrow();
    expect(() => querySaveSchema.parse({
      title: "many rows",
      columns: ["a"],
      rows: Array.from({ length: 1001 }, () => ["x"]),
    })).toThrow();
    expect(() => querySaveSchema.parse({
      title: "oversize",
      columns: ["a"],
      rows: Array.from({ length: 1000 }, () => ["y".repeat(6000)]),
    })).toThrow();
    expect(() => querySaveSchema.parse({
      title: "bad sensitivity",
      columns: ["a"],
      rows: [["1"]],
      sensitivity: "top_secret",
    })).toThrow();
    expect(QUERY_MAX_RESULT_BYTES).toBe(5 * 1024 * 1024);
  });

  it("validates save and list responses (summary only, no storage ids)", () => {
    expect(querySaveResponseSchema.parse({
      id: "qsr_01h8",
      run_id: "qr_01h8",
      title: "Q4 report",
      row_count: 2,
      asset_id: null,
      created_at: "2026-12-20T00:00:00.000Z",
    })).not.toHaveProperty("file_id");
    expect(() => querySaveResponseSchema.parse({
      id: "qsr_01h8",
      run_id: "qr_01h8",
      title: "Q4 report",
      row_count: 2,
      asset_id: null,
      created_at: "2026-12-20T00:00:00.000Z",
      storage_uri: "s3://bucket/key",
    })).toThrow();

    const list = {
      items: [{
        id: "qr_01h8",
        run_kind: "aggregate",
        status: "succeeded",
        source_count: 2,
        row_count: 10,
        bytes_returned: 1024,
        elapsed_ms: 120,
        truncated: false,
        error_code: null,
        created_at: "2026-12-20T00:00:00.000Z",
      }],
      limit: 50,
      offset: 0,
    };
    expect(queryRunListResponseSchema.parse(list)).toEqual(list);
    expect(() => queryRunListResponseSchema.parse({
      items: [{ ...list.items[0], principal_id: "7" }],
      limit: 50,
      offset: 0,
    })).toThrow();
  });
});
