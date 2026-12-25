import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginRegistry } from "../src/plugins/registry.js";
import type { PluginManifest } from "../src/plugins/types.js";

const manifest: PluginManifest = {
  key: "demo",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({}),
  inputs: [
    {
      key: "source",
      type: "corekg.source",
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
  supports: ["text"],
  defaultEnabled: true,
};

describe("InMemoryPluginRegistry", () => {
  it("registers and resolves by key@version", () => {
    const registry = createPluginRegistry();
    registry.register(manifest, { handle: async () => ({ status: "accepted" }) });
    expect(registry.get("demo@1.0.0")?.manifest.key).toBe("demo");
    expect(registry.get("demo@2.0.0")).toBeUndefined();
    expect(registry.list()).toEqual([manifest]);
  });
  it("rejects duplicate key@version", () => {
    const registry = createPluginRegistry();
    registry.register(manifest, { handle: async () => ({ status: "accepted" }) });
    expect(() => registry.register(manifest, { handle: async () => ({ status: "accepted" }) })).toThrow(/duplicate/);
  });
  it("rejects non-strict manifests", () => {
    const registry = createPluginRegistry();
    expect(() =>
      registry.register(
        { ...manifest, configSchema: z.object({}) },
        { handle: async () => ({ status: "accepted" }) },
      ),
    ).toThrow(/strict/);
  });
});
