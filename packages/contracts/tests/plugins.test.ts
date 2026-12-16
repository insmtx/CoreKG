import { describe, expect, it } from "vitest";
import {
  namespacePluginListResponseSchema,
  namespacePluginResponseSchema,
  namespacePluginUpdateSchema,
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
    };
    expect(namespacePluginResponseSchema.safeParse(item).success).toBe(true);
    expect(namespacePluginListResponseSchema.safeParse({ items: [item] }).success).toBe(true);
    expect(namespacePluginResponseSchema.safeParse({ ...item, kinds: ["unknown"] }).success).toBe(
      false,
    );
  });
});
