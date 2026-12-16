import { describe, expect, it } from "vitest";
import {
  databaseConnectionCreateSchema,
  databaseConnectionTestResponseSchema,
  databaseConnectionUpdateSchema,
  databaseQueryResponseSchema,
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

  it("rejects invalid table identifiers and empty whitelists", () => {
    expect(
      databaseConnectionCreateSchema.safeParse({
        name: "erp",
        driver: "mysql",
        dsn_ref: "SOURCE_ERP",
        schema_name: "public",
        allowed_tables: [{ name: "orders; drop", primary_key: "id", columns: ["id"] }],
      }).success,
    ).toBe(false);
    expect(
      databaseConnectionCreateSchema.safeParse({
        name: "erp",
        driver: "mysql",
        dsn_ref: "SOURCE_ERP",
        schema_name: "public",
        allowed_tables: [],
      }).success,
    ).toBe(false);
  });

  it("accepts partial updates and test/query responses", () => {
    expect(databaseConnectionUpdateSchema.safeParse({ name: "erp2" }).success).toBe(true);
    expect(
      databaseConnectionTestResponseSchema.safeParse({
        connection_status: "invalid",
        failure_reason: "auth failed",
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
});
