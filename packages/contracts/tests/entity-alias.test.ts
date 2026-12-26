import { describe, expect, it } from "vitest";
import {
  createEntityAliasBodySchema,
  entityAliasesInputSchema,
  entityAliasListSchema,
  entityAliasSchema,
  entityAliasSourceSchema,
} from "../src/index.js";

describe("entity alias contracts", () => {
  it("accepts the three sources and rejects anything else", () => {
    for (const source of ["manual", "extraction", "merge"]) {
      expect(entityAliasSourceSchema.parse(source)).toBe(source);
    }
    expect(entityAliasSourceSchema.safeParse("import").success).toBe(false);
  });

  it("keeps the create body strict with an optional source", () => {
    expect(createEntityAliasBodySchema.parse({ alias: "Ali" })).toEqual({ alias: "Ali" });
    expect(createEntityAliasBodySchema.parse({ alias: "Ali", source: "merge" })).toEqual({
      alias: "Ali",
      source: "merge",
    });
    expect(createEntityAliasBodySchema.safeParse({ alias: "Ali", extra: 1 }).success).toBe(false);
    expect(createEntityAliasBodySchema.safeParse({ alias: "" }).success).toBe(false);
    expect(createEntityAliasBodySchema.safeParse({}).success).toBe(false);
  });

  it("bounds the aliases[] input carried by create/PATCH bodies", () => {
    expect(entityAliasesInputSchema.parse(["Ali", "Alicia"])).toEqual(["Ali", "Alicia"]);
    expect(entityAliasesInputSchema.safeParse([""]).success).toBe(false);
    expect(entityAliasesInputSchema.safeParse([3]).success).toBe(false);
    expect(entityAliasesInputSchema.safeParse(Array.from({ length: 201 }, (_, i) => `a${i}`)).success).toBe(false);
  });

  it("shapes the alias response with public ids only", () => {
    const alias = {
      public_id: "als1",
      alias: "Ali",
      source: "manual" as const,
      created_at: "2026-12-27T00:00:00.000Z",
    };
    expect(entityAliasSchema.parse(alias)).toEqual(alias);
    expect(entityAliasListSchema.parse({ items: [alias] })).toEqual({ items: [alias] });
    // Internal ids never survive the wire shape.
    expect(entityAliasSchema.parse({ ...alias, id: 501 })).toEqual(alias);
  });
});
