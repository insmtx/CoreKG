import { describe, expect, it } from "vitest";
import {
  formatDatabaseCell,
  validateDatabaseParams,
} from "../src/source-connectors/index.js";

describe("database value formatting and params", () => {
  it("formats cells without losing nulls, precision or binary", () => {
    expect(formatDatabaseCell(null, "postgres")).toBeNull();
    expect(formatDatabaseCell(undefined, "postgres")).toBeNull();
    expect(formatDatabaseCell("123.4500", "postgres")).toBe("123.4500");
    expect(formatDatabaseCell(9007199254740993n, "postgres")).toBe("9007199254740993");
    expect(formatDatabaseCell(Buffer.from([0, 255]), "mysql")).toBe("0x00ff");
    expect(formatDatabaseCell(new Date("2026-01-02T03:04:05.000Z"), "postgres")).toBe(
      "2026-01-02T03:04:05.000Z",
    );
    expect(formatDatabaseCell({ a: 1 }, "postgres")).toBe('{"a":1}');
    expect(formatDatabaseCell(true, "postgres")).toBe("true");
  });

  it("validates parameter arrays and rejects unsafe values", () => {
    expect(validateDatabaseParams([null, true, 1, "2", "9007199254740993"])).toHaveLength(5);
    expect(() => validateDatabaseParams(Array.from({ length: 257 }, () => 1))).toThrow(
      /too_many_parameters/,
    );
    expect(() => validateDatabaseParams([{ a: 1 }])).toThrow(/invalid_argument/);
    expect(() => validateDatabaseParams([[1]])).toThrow(/invalid_argument/);
    expect(() => validateDatabaseParams([9007199254740992])).toThrow(/invalid_argument/);
    expect(() => validateDatabaseParams("not-array")).toThrow(/invalid_argument/);
  });
});
