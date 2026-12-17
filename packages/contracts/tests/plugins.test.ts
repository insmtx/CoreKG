import { describe, expect, it } from "vitest";
import {
  namespacePluginListResponseSchema,
  namespacePluginResponseSchema,
  namespacePluginUpdateSchema,
  pluginConfigSchemaSchema,
} from "../src/index.js";

describe("namespace plugin contracts", () => {
  it("requires enabled or config on update", () => {
    expect(namespacePluginUpdateSchema.safeParse({}).success).toBe(false);
    expect(namespacePluginUpdateSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(namespacePluginUpdateSchema.safeParse({ config: { a: 1 } }).success).toBe(true);
  });

  it("validates plugin responses and lists", () => {
    const item = {
      key: "document.tags",
      name: "document.tags",
      version: "1.0.0",
      kinds: ["capability"],
      enabled: true,
      default_enabled: true,
      config: {},
      resource_types: ["tag_group", "tag"],
      ui: { entry: "tags" },
      config_schema: { type: "object", properties: {}, additionalProperties: false },
    };
    expect(namespacePluginResponseSchema.safeParse(item).success).toBe(true);
    expect(namespacePluginListResponseSchema.safeParse({ items: [item] }).success).toBe(true);
    expect(namespacePluginResponseSchema.safeParse({ ...item, kinds: ["unknown"] }).success).toBe(
      false,
    );
    const withoutSchema: Record<string, unknown> = { ...item };
    delete withoutSchema.config_schema;
    expect(namespacePluginResponseSchema.safeParse(withoutSchema).success).toBe(false);
  });

  it("accepts the supported config schema subset", () => {
    const schema = {
      type: "object",
      properties: {
        chain: {
          type: "array",
          minItems: 1,
          items: { type: "string", enum: ["mineru", "plaintext", "excel"] },
        },
        chunkerVersion: { type: "string", minLength: 1, default: "v1" },
        modelProfileId: { type: "integer", exclusiveMinimum: 0 },
      },
      required: ["chain"],
      additionalProperties: false,
    };
    expect(pluginConfigSchemaSchema.safeParse(schema).success).toBe(true);
    expect(
      pluginConfigSchemaSchema.safeParse({
        type: "object",
        properties: { bad: { type: "object" } },
      }).success,
    ).toBe(false);
  });

  it("accepts an unsupported schema marker", () => {
    expect(
      pluginConfigSchemaSchema.safeParse({
        type: "object",
        properties: {},
        additionalProperties: false,
        unsupported: true,
      }).success,
    ).toBe(true);
  });
});
