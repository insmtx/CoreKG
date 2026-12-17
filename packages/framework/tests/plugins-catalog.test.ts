import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginCatalog } from "../src/plugins/catalog.js";
import { allowAllPluginGate } from "../src/plugins/gate.js";
import type { PluginManifest } from "../src/plugins/types.js";

const base = {
  key: "demo",
  version: "1.0.0",
  configSchema: z.strictObject({}),
  inputs: ["source"],
  outputs: ["ir"],
};

const manifest: PluginManifest = {
  ...base,
  kinds: ["parser"],
  supports: ["text"],
  defaultEnabled: true,
};

describe("PluginCatalog", () => {
  it("rejects non-strict config schemas", () => {
    expect(() =>
      createPluginCatalog([{ ...manifest, configSchema: z.object({}) }]),
    ).toThrow(/strict/);
  });

  it("rejects malformed parser routing metadata", () => {
    expect(() =>
      createPluginCatalog([
        {
          ...manifest,
          parser: { mimeTypes: ["application/pdf"], extensions: ["pdf"], execution: "pipeline" },
        },
      ]),
    ).not.toThrow();
    expect(() =>
      createPluginCatalog([
        {
          ...manifest,
          parser: { mimeTypes: [""], extensions: ["pdf"], execution: "pipeline" },
        },
      ]),
    ).toThrow(/parser routing/);
    expect(() =>
      createPluginCatalog([
        {
          ...manifest,
          parser: {
            mimeTypes: ["application/pdf"],
            extensions: ["pdf"],
            execution: "unknown" as never,
          },
        },
      ]),
    ).toThrow(/parser routing/);
  });

  it("rejects duplicate key@version", () => {
    expect(() => createPluginCatalog([manifest, manifest])).toThrow(/duplicate/);
  });

  it("rejects a second version of the same key", () => {
    expect(() =>
      createPluginCatalog([manifest, { ...manifest, version: "2.0.0" }]),
    ).toThrow(new Error("duplicate plugin key: demo"));
  });

  it("looks up manifests by key@version and key", () => {
    const catalog = createPluginCatalog([manifest]);
    expect(catalog.get("demo@1.0.0")?.key).toBe("demo");
    expect(catalog.getByKey("demo")?.version).toBe("1.0.0");
    expect(catalog.get("demo@2.0.0")).toBeUndefined();
    expect(catalog.getByKey("missing")).toBeUndefined();
    expect(catalog.list()).toEqual([manifest]);
  });

  it("validates manifest fields", () => {
    expect(() => createPluginCatalog([{ ...manifest, key: "Bad" }])).toThrow(/key/);
    expect(() => createPluginCatalog([{ ...manifest, version: "1.0" }])).toThrow(/version/);
    expect(() => createPluginCatalog([{ ...manifest, kinds: [] }])).toThrow(/kinds/);
    expect(() =>
      createPluginCatalog([{ ...manifest, kinds: ["bogus" as never] }]),
    ).toThrow(/kinds/);
    expect(() =>
      createPluginCatalog([{ ...base, kinds: ["parser"] }]),
    ).toThrow(/supports/);
    expect(() =>
      createPluginCatalog([{ ...base, key: "src", kinds: ["source"] }]),
    ).toThrow(/resourceTypes/);
    expect(() =>
      createPluginCatalog([{ ...base, key: "cap", kinds: ["capability"] }]),
    ).toThrow(/resourceTypes/);
    expect(() =>
      createPluginCatalog([{ ...manifest, ui: { entry: "bogus" as never } }]),
    ).toThrow(/ui\.entry/);
  });
});

describe("allowAllPluginGate", () => {
  it("allows every namespace and plugin", async () => {
    await expect(allowAllPluginGate.isEnabled(1, "demo")).resolves.toBe(true);
    await expect(allowAllPluginGate.isAnyEnabled(1, ["demo"])).resolves.toBe(true);
    await expect(allowAllPluginGate.requireEnabled(1, "demo")).resolves.toBeUndefined();
  });
});
