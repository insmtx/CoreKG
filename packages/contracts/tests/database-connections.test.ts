import { describe, expect, it } from "vitest";
import {
  DATABASE_DRIVERS,
  DATABASE_GRANT_LEVELS,
  databaseAccessRequestCreateSchema,
  databaseColumnInfoSchema,
  databaseConnectionCreateSchema,
  databaseConnectionResponseSchema,
  databaseConnectionTestResponseSchema,
  databaseConnectionUpdateSchema,
  databaseGrantListResponseSchema,
  databaseGrantSetSchema,
  databaseQueryResponseSchema,
  databaseRecordResponseSchema,
  databaseRequestResolveSchema,
  databaseRequestResponseSchema,
  databaseSavedQuerySchema,
  databaseTableInfoSchema,
} from "../src/index.js";

describe("database connection contracts", () => {
  it("validates connection create requests and dsn_ref prefix", () => {
    expect(
      databaseConnectionCreateSchema.safeParse({
        name: "erp",
        driver: "postgres",
        dsn_ref: "SOURCE_ERP",
        schema_name: "public",
        allowed_tables: [{ name: "orders", primary_key: "id", columns: ["id", "name"] }],
      }).success,
    ).toBe(true);
    expect(
      databaseConnectionCreateSchema.safeParse({
        name: "erp",
        driver: "postgres",
        dsn_ref: "DATABASE_URL",
        schema_name: "public",
        allowed_tables: [{ name: "orders", primary_key: "id", columns: ["id"] }],
      }).success,
    ).toBe(false);
  });

  it("rejects invalid table identifiers", () => {
    expect(
      databaseConnectionCreateSchema.safeParse({
        name: "erp",
        driver: "mysql",
        dsn_ref: "SOURCE_ERP",
        schema_name: "public",
        allowed_tables: [{ name: "orders; drop", primary_key: "id", columns: ["id"] }],
      }).success,
    ).toBe(false);
  });

  it("accepts all drivers and empty whitelist", () => {
    expect([...DATABASE_DRIVERS]).toEqual([
      "postgres",
      "mysql",
      "mariadb",
      "sqlite",
      "clickhouse",
    ]);
    for (const driver of DATABASE_DRIVERS) {
      expect(
        databaseConnectionCreateSchema.safeParse({
          driver,
          dsn_ref: "SOURCE_ERP",
          allowed_tables: [],
        }).success,
      ).toBe(true);
    }
  });

  it("accepts partial updates and expanded responses", () => {
    expect(databaseConnectionUpdateSchema.safeParse({ name: "erp2" }).success).toBe(true);
    expect(
      databaseConnectionTestResponseSchema.safeParse({
        connection_status: "invalid",
        failure_reason: "auth_failed",
        version: "",
        table_count: 0,
        tables_truncated: false,
        elapsed_ms: 12,
      }).success,
    ).toBe(true);
    expect(
      databaseConnectionResponseSchema.safeParse({
        id: "conn1",
        namespace_id: "ns1",
        name: "erp",
        driver: "sqlite",
        dsn_ref: "SOURCE_ERP",
        schema_name: "main",
        allowed_tables: [],
        status: "active",
        last_test_ok: null,
        last_tested_at: null,
        created_at: "2026-12-17T00:00:00.000Z",
        updated_at: "2026-12-17T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      databaseQueryResponseSchema.safeParse({
        columns: ["id", "name"],
        rows: [["1", null]],
        truncated: false,
        row_count: 1,
        elapsed_ms: 4,
        affected: 0,
        record_id: "rec1",
      }).success,
    ).toBe(true);
    expect(
      databaseQueryResponseSchema.safeParse({
        columns: ["id"],
        rows: [["1"]],
        truncated: false,
        row_count: 1,
        elapsed_ms: 4,
      }).success,
    ).toBe(true);
  });

  it("validates schema, grant, request, record and saved query contracts", () => {
    expect(databaseTableInfoSchema.parse({ name: "orders" })).toEqual({ name: "orders" });
    expect(
      databaseColumnInfoSchema.parse({
        name: "id",
        data_type: "bigint",
        nullable: false,
        primary_key: true,
      }),
    ).toEqual({ name: "id", data_type: "bigint", nullable: false, primary_key: true });
    expect([...DATABASE_GRANT_LEVELS]).toEqual(["read", "ask", "write", "none"]);
    expect(
      databaseGrantListResponseSchema.safeParse({
        default_level: "read",
        overrides: [{ api_key_id: "k1", api_key_name: "agent", level: "ask" }],
      }).success,
    ).toBe(true);
    expect(databaseGrantSetSchema.safeParse({ level: null, request: "req1" }).success).toBe(true);
    expect(
      databaseRequestResolveSchema.safeParse({ decision: "once", connection_id: "conn1" }).success,
    ).toBe(true);
    expect(
      databaseAccessRequestCreateSchema.safeParse({
        namespace_id: "ns1",
        reason: "need read",
        sql: "select 1",
        params: [null, 1, "2", true],
      }).success,
    ).toBe(true);
    expect(
      databaseRequestResponseSchema.safeParse({
        id: "req1",
        request_kind: "access",
        action: "query",
        api_key: { id: "k1", name: "agent" },
        connection: null,
        reason: "need read",
        sql: "select 1",
        params_text: "[]",
        status: "pending",
        expires_at: "2026-12-17T00:05:00.000Z",
        created_at: "2026-12-17T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      databaseRecordResponseSchema.safeParse({
        id: "rec1",
        connection_id: "conn1",
        principal_kind: "user",
        principal_id: "u1",
        action: "query",
        sql: "select 1",
        sql_complete: true,
        parameterized: false,
        sql_sha256: "a".repeat(64),
        success: true,
        error_code: null,
        row_count: 1,
        affected_rows: null,
        elapsed_ms: 3,
        truncated: false,
        has_result: true,
        created_at: "2026-12-17T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      databaseSavedQuerySchema.safeParse({
        id: "s1",
        connection_id: "conn1",
        sql: "select 1",
        sql_sha256: "a".repeat(64),
        created_at: "2026-12-17T00:00:00.000Z",
        updated_at: "2026-12-17T00:00:00.000Z",
      }).success,
    ).toBe(true);
  });
});
