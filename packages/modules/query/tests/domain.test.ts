import { describe, expect, it } from "vitest";
import {
  buildRequestSummary,
  canonicalJson,
  canonicalRequestHash,
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_BYTES,
  QUERY_MAX_CONCURRENCY,
  QUERY_MAX_ROWS,
  QUERY_MAX_TARGETS,
  QUERY_MAX_TIMEOUT_MS,
  QUERY_REQUEST_SUMMARY_MAX,
  QUERY_SOURCE_KINDS,
  truncateResult,
  type QueryExecutionInput,
  type QueryExecutionResult,
  type QuerySourcePort,
} from "../src/index.js";

function result(rows: Array<Array<string | null>>, truncated = false): QueryExecutionResult {
  return {
    columns: ["a"],
    rows,
    rowCount: rows.length,
    bytesReturned: 0,
    truncated,
    elapsedMs: 1,
  };
}

describe("query domain rules", () => {
  it("exposes the exact source kinds and v1 limits", () => {
    expect(QUERY_SOURCE_KINDS).toEqual([
      "internal_knowledge",
      "internal_memory",
      "database_connection",
      "object_files",
      "olap",
      "saas_api",
      "plugin",
    ]);
    expect(QUERY_DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(QUERY_MAX_TIMEOUT_MS).toBe(60_000);
    expect(QUERY_MAX_ROWS).toBe(1_000);
    expect(QUERY_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect(QUERY_MAX_TARGETS).toBe(8);
    expect(QUERY_MAX_CONCURRENCY).toBe(4);
    expect(QUERY_REQUEST_SUMMARY_MAX).toBe(2048);
  });

  it("keeps the QuerySourcePort shape executable", async () => {
    const input: QueryExecutionInput = {
      orgId: 1,
      namespaceId: 2,
      sourcePublicId: "qs_1",
      source: { publicId: "qs_1", sourceKind: "plugin", ownerKey: "acme.search", capabilities: {} },
      principal: { kind: "user", userId: 5, orgId: 1 },
      query: "hello",
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: QUERY_DEFAULT_TIMEOUT_MS },
    };
    const port: QuerySourcePort = {
      kind: "internal_knowledge",
      async describe() {
        return {
          kind: "internal_knowledge",
          sourcePublicId: "qs_1",
          displayName: "Knowledge base",
          capabilities: {},
          limits: { maxRows: 10, maxBytes: 1024, timeoutMs: 1000 },
        };
      },
      async execute(execInput) {
        return result([[execInput.query ?? ""]]);
      },
    };
    expect((await port.describe({ orgId: 1, namespaceId: 2, sourcePublicId: "qs_1" })).kind).toBe(
      "internal_knowledge",
    );
    const exec = await port.execute(input);
    expect(exec.rows).toEqual([["hello"]]);
  });

  it("canonicalizes objects by key order but preserves array order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
    expect(canonicalJson({ a: [2, 1], b: 1 })).toBe('{"a":[2,1],"b":1}');
  });

  it("hashes requests stably, key-order independent and value sensitive", () => {
    const base = {
      mode: "aggregate" as const,
      targets: [
        { sourceId: "qs_1", query: "select 1", params: [1, 2], input: { a: 1, b: 2 } },
        { sourceId: "qs_2" },
      ],
    };
    const hash = canonicalRequestHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(canonicalRequestHash({ ...base, targets: [
      { sourceId: "qs_1", input: { b: 2, a: 1 }, params: [1, 2], query: "select 1" },
      { sourceId: "qs_2" },
    ] })).toBe(hash);
    // Array order is significant.
    expect(canonicalRequestHash({ ...base, targets: [
      { sourceId: "qs_1", query: "select 1", params: [2, 1] },
      { sourceId: "qs_2" },
    ] })).not.toBe(hash);
    // Query text is significant.
    expect(canonicalRequestHash({ ...base, targets: [
      { sourceId: "qs_1", query: "select 2", params: [1, 2] },
      { sourceId: "qs_2" },
    ] })).not.toBe(hash);
    // Target order is significant.
    expect(canonicalRequestHash({ mode: "aggregate", targets: [base.targets[1]!, base.targets[0]!] }))
      .not.toBe(hash);
  });

  it("summarizes requests without leaking query/params/input values", () => {
    const summary = buildRequestSummary("aggregate", [
      { sourceId: "qs_kb", query: "SELECT s3cr3t-token FROM users", params: ["hunter2"], input: { api_key: "sk-leak-me" } },
      { sourceId: "qs_mem", query: "recall password=plain" },
    ]);
    expect(summary).toContain("aggregate");
    expect(summary).toContain("qs_kb");
    expect(summary).toContain("qs_mem");
    expect(summary).not.toContain("s3cr3t-token");
    expect(summary).not.toContain("hunter2");
    expect(summary).not.toContain("sk-leak-me");
    expect(summary).not.toContain("plain");
    expect(summary.length).toBeLessThanOrEqual(QUERY_REQUEST_SUMMARY_MAX);
  });

  it("truncates oversized summaries to the column limit", () => {
    const input: Record<string, unknown> = {};
    for (let i = 0; i < 500; i += 1) input[`filter_key_number_${i}`] = i;
    const summary = buildRequestSummary("single", [{ sourceId: "qs_big", input }]);
    expect(summary.length).toBeLessThanOrEqual(QUERY_REQUEST_SUMMARY_MAX);
  });

  it("caps rows first, then serialized bytes, and marks truncation", () => {
    const rows: Array<Array<string | null>> = Array.from({ length: 10 }, (_, i) => [`row-${i}`]);
    const byRows = truncateResult(result(rows), { maxRows: 3, maxBytes: QUERY_MAX_BYTES });
    expect(byRows.rows.map((r) => r[0])).toEqual(["row-0", "row-1", "row-2"]);
    expect(byRows.rowCount).toBe(3);
    expect(byRows.truncated).toBe(true);

    const padded: Array<Array<string | null>> = Array.from({ length: 5 }, (_, i) => [`${i}${"x".repeat(50)}`]);
    const byBytes = truncateResult(result(padded), { maxRows: 100, maxBytes: 160 });
    expect(byBytes.rows.length).toBeLessThan(padded.length);
    expect(byBytes.rows.length).toBeGreaterThan(0);
    expect(byBytes.bytesReturned).toBeLessThanOrEqual(160);
    expect(byBytes.truncated).toBe(true);
  });

  it("recomputes rowCount and serialized bytesReturned and keeps an untouched result", () => {
    const kept = truncateResult(result([["1"], ["2"], ["3"]]), { maxRows: 100, maxBytes: QUERY_MAX_BYTES });
    expect(kept.rowCount).toBe(3);
    expect(kept.bytesReturned).toBe(
      Buffer.byteLength(JSON.stringify({ columns: ["a"], rows: [["1"], ["2"], ["3"]] }), "utf8"),
    );
    expect(kept.truncated).toBe(false);
    const passthrough = truncateResult(result([["1"]], true), { maxRows: 100, maxBytes: QUERY_MAX_BYTES });
    expect(passthrough.truncated).toBe(true);
  });
});
