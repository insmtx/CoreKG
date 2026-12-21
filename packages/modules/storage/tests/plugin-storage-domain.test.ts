import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import {
  COLLECTION_INDEXED_FIELDS_MAX,
  MAX_RECORD_BYTES,
  PLUGIN_COLLECTION_NAME_RE,
  PLUGIN_DEFAULT_MAX_BYTES,
  PLUGIN_DEFAULT_MAX_RECORDS,
  PLUGIN_FIELD_RE,
  validateIndexedFields,
} from "../src/domain/plugin-storage.js";

function invalidFields(input: unknown): AppError {
  try {
    validateIndexedFields(input);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("expected validateIndexedFields to throw");
}

describe("plugin storage domain", () => {
  it("pins quota and field limits", () => {
    expect(PLUGIN_DEFAULT_MAX_BYTES).toBe(100 * 1024 * 1024);
    expect(PLUGIN_DEFAULT_MAX_RECORDS).toBe(10_000);
    expect(MAX_RECORD_BYTES).toBe(64 * 1024);
    expect(COLLECTION_INDEXED_FIELDS_MAX).toBe(16);
  });

  it("matches the contract field and name patterns", () => {
    expect(PLUGIN_FIELD_RE.test("created_at")).toBe(true);
    expect(PLUGIN_FIELD_RE.test("_x")).toBe(true);
    expect(PLUGIN_FIELD_RE.test("1x")).toBe(false);
    expect(PLUGIN_FIELD_RE.test("x".repeat(65))).toBe(false);
    expect(PLUGIN_COLLECTION_NAME_RE.test("orders_v2")).toBe(true);
    expect(PLUGIN_COLLECTION_NAME_RE.test("orders-v2")).toBe(true);
    expect(PLUGIN_COLLECTION_NAME_RE.test("_orders")).toBe(false);
    expect(PLUGIN_COLLECTION_NAME_RE.test("x".repeat(65))).toBe(false);
  });

  it("accepts empty and valid field lists preserving order", () => {
    expect(validateIndexedFields([])).toEqual([]);
    expect(validateIndexedFields(["sku", "b", "a"])).toEqual(["sku", "b", "a"]);
    expect(validateIndexedFields(Array.from({ length: 16 }, (_, i) => `f${i}`))).toHaveLength(16);
  });

  it("rejects non-arrays, invalid names, duplicates and >16 entries", () => {
    for (const input of ["sku", null, undefined, 42, {}, [1], [null], ["ok", 2]]) {
      expect(invalidFields(input).code, JSON.stringify(input)).toBe("invalid_argument");
    }
    for (const field of ["1x", "a b", "", "a-b", "x".repeat(65)]) {
      expect(invalidFields([field]).status, field).toBe(400);
    }
    expect(invalidFields(["a", "a"]).code).toBe("invalid_argument");
    expect(invalidFields(Array.from({ length: 17 }, (_, i) => `f${i}`)).code).toBe("invalid_argument");
  });
});
