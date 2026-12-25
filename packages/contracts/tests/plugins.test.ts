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
      stage: false,
      inputs: [],
      outputs: [],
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

  it("validates stage and typed artifact contracts on plugin responses", () => {
    const contracts = {
      stage: true,
      inputs: [
        {
          key: "document_version",
          type: "corekg.document.version",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      outputs: [
        {
          key: "ir",
          type: "corekg.document.ir",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
    };
    const item = {
      key: "parser-router",
      name: "parser-router",
      version: "1.0.0",
      kinds: ["parser"],
      enabled: true,
      default_enabled: true,
      config: {},
      resource_types: [],
      config_schema: { type: "object", properties: {}, additionalProperties: false },
      ...contracts,
    };
    const parsed = namespacePluginResponseSchema.safeParse(item);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.stage).toBe(true);
    expect(parsed.data?.inputs).toEqual(contracts.inputs);
    expect(parsed.data?.outputs).toEqual(contracts.outputs);
    expect(
      namespacePluginResponseSchema.safeParse({
        ...item,
        outputs: [{ ...contracts.outputs[0], cardinality: "two" }],
      }).success,
    ).toBe(false);
    expect(
      namespacePluginResponseSchema.safeParse({
        ...item,
        inputs: [{ ...contracts.inputs[0], type: "" }],
      }).success,
    ).toBe(false);
  });

  it("accepts and preserves smart import declarations", () => {
    const importCapability = {
      formats: ["txt", "csv", "xlsx"] as const,
      max_file_bytes: 1024 * 1024,
      max_text_chars: 20_000,
      max_items: 200,
      targets: [
        { key: "tags", preview_path: "/v3/tags/import/preview", bulk_path: "/v3/tags/bulk" },
      ],
    };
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
      stage: false,
      inputs: [],
      outputs: [],
      import: importCapability,
    };
    const parsed = namespacePluginResponseSchema.safeParse(item);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.import).toEqual(importCapability);
    expect(
      namespacePluginResponseSchema.safeParse({
        ...item,
        import: { ...importCapability, formats: ["pdf"] },
      }).success,
    ).toBe(false);
    expect(
      namespacePluginResponseSchema.safeParse({
        ...item,
        import: { ...importCapability, targets: [] },
      }).success,
    ).toBe(false);
    expect(
      namespacePluginResponseSchema.safeParse({
        ...item,
        import: {
          ...importCapability,
          targets: [{ key: "tags", preview_path: "/api/tags", bulk_path: "/v3/tags/bulk" }],
        },
      }).success,
    ).toBe(false);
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
