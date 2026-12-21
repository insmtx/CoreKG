import { describe, expect, it } from "vitest";
import { z } from "zod";
import { schemaOf } from "../src/application/plugin-service.js";

describe("schemaOf", () => {
  it("converts a parser-router style schema to the config subset", () => {
    const schema = schemaOf(
      z.strictObject({
        chain: z.array(z.enum(["mineru", "plaintext", "excel"])).min(1),
      }),
    );
    expect(schema).toEqual({
      type: "object",
      properties: {
        chain: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: ["mineru", "plaintext", "excel"] },
        },
      },
      required: ["chain"],
      additionalProperties: false,
    });
  });

  it("keeps defaults and integer bounds for passage.index", () => {
    const schema = schemaOf(
      z.strictObject({
        chunkerVersion: z.enum(["v1", "heading-v1", "window-v1"]).default("v1"),
        modelProfileId: z.number().int().positive().optional(),
      }),
    );
    expect(schema).toEqual({
      type: "object",
      properties: {
        chunkerVersion: {
          type: "string",
          enum: ["v1", "heading-v1", "window-v1"],
          default: "v1",
        },
        modelProfileId: { type: "integer", exclusiveMinimum: 0, maximum: 9007199254740991 },
      },
      required: ["chunkerVersion"],
      additionalProperties: false,
    });
  });

  it("returns an empty schema for strictObject({})", () => {
    expect(schemaOf(z.strictObject({}))).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });

  it("marks schemas outside the subset as unsupported", () => {
    const schema = schemaOf(
      z.strictObject({ nested: z.strictObject({ inner: z.string() }) }),
    );
    expect(schema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
      unsupported: true,
    });
  });
});
