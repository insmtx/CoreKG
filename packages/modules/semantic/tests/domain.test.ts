import { describe, expect, it } from "vitest";
import type { Fact, FactValue } from "../src/domain/fact.js";
import { intervalsOverlap, isValidAt } from "../src/domain/validity.js";
import { normalizeEntityName } from "../src/domain/entity.js";

describe("normalizeEntityName", () => {
  it("folds full-width characters and case", () => {
    expect(normalizeEntityName("  Ａlice   Smith ")).toBe("alice smith");
  });

  it("collapses tabs and repeated whitespace", () => {
    expect(normalizeEntityName("ALICE\t SMITH")).toBe("alice smith");
  });

  it("keeps an empty string empty", () => {
    expect(normalizeEntityName("")).toBe("");
  });
});

describe("isValidAt", () => {
  const from = new Date("2026-01-01T10:00:00Z");

  it("includes valid_from and excludes valid_to (half open)", () => {
    const to = new Date("2026-01-01T11:00:00Z");
    expect(isValidAt(from, to, from)).toBe(true);
    expect(isValidAt(from, to, new Date("2026-01-01T10:30:00Z"))).toBe(true);
    expect(isValidAt(from, to, to)).toBe(false);
  });

  it("treats an open valid_to as still valid", () => {
    expect(isValidAt(from, null, new Date("2030-01-01T00:00:00Z"))).toBe(true);
  });
});

describe("intervalsOverlap", () => {
  const t = (hour: number): Date => new Date(`2026-01-01T${String(hour).padStart(2, "0")}:00:00Z`);

  it("treats adjacent half-open intervals as disjoint", () => {
    expect(intervalsOverlap(t(10), t(11), t(11), t(12))).toBe(false);
  });

  it("detects containment", () => {
    expect(intervalsOverlap(t(10), t(20), t(12), t(15))).toBe(true);
  });

  it("detects a partial intersection", () => {
    expect(intervalsOverlap(t(10), t(15), t(12), t(20))).toBe(true);
  });

  it("handles open-ended intervals", () => {
    expect(intervalsOverlap(t(10), null, t(12), t(20))).toBe(true);
    expect(intervalsOverlap(t(10), t(11), t(12), null)).toBe(false);
  });
});

describe("FactValue", () => {
  it("discriminates typed values", () => {
    const values: FactValue[] = [
      { type: "string", value: "42" },
      { type: "number", value: 42 },
      { type: "time", value: new Date("2026-01-01T00:00:00Z") },
      { type: "bool", value: true },
    ];
    const fact: Pick<Fact, "value"> = { value: values[1]! };
    expect(fact.value.type).toBe("number");
  });
});
