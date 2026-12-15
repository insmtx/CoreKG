import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginRegistry } from "../src/plugins/registry.js";

const manifest = {
  name: "demo",
  version: "1.0.0",
  kind: "parser" as const,
  configSchema: z.object({}),
  inputs: ["source"],
  outputs: ["ir"],
  supports: ["text" as const],
};

describe("InMemoryPluginRegistry", () => {
  it("registers and resolves by name@version", () => {
    const registry = createPluginRegistry();
    registry.register(manifest, { handle: async () => {} });
    expect(registry.get("demo@1.0.0")?.manifest.name).toBe("demo");
    expect(registry.get("demo@2.0.0")).toBeUndefined();
    expect(registry.list()).toEqual([manifest]);
  });
  it("rejects duplicate name@version", () => {
    const registry = createPluginRegistry();
    registry.register(manifest, { handle: async () => {} });
    expect(() => registry.register(manifest, { handle: async () => {} })).toThrow(/duplicate/);
  });
});
