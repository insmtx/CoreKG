import { describe, expect, it } from "vitest";
import { z } from "zod";
import { IMPORT_MAX_FILE_BYTES, IMPORT_MAX_ITEMS, IMPORT_MAX_TEXT_CHARS } from "../src/import/limits.js";
import { createPluginCatalog } from "../src/plugins/catalog.js";
import { allowAllPluginGate } from "../src/plugins/gate.js";
import type { PluginImportCapability, PluginManifest } from "../src/plugins/types.js";

const sourceInput = {
  key: "source",
  type: "corekg.source",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one" as const,
};

const irOutput = {
  key: "ir",
  type: "corekg.document.ir",
  schemaVersion: "1.0",
  required: true,
  cardinality: "one" as const,
};

const base = {
  key: "demo",
  version: "1.0.0",
  configSchema: z.strictObject({}),
  inputs: [sourceInput],
  outputs: [irOutput],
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

  it("registers valid smart import declarations", () => {
    const importCapability: PluginImportCapability = {
      formats: ["txt", "csv", "xlsx"],
      maxFileBytes: IMPORT_MAX_FILE_BYTES,
      maxTextChars: IMPORT_MAX_TEXT_CHARS,
      maxItems: IMPORT_MAX_ITEMS,
      targets: [
        { key: "tags", previewPath: "/v3/tags/import/preview", bulkPath: "/v3/tags/bulk" },
      ],
    };
    const withImport: PluginManifest = { ...manifest, import: importCapability };
    const catalog = createPluginCatalog([withImport]);
    expect(catalog.getByKey("demo")?.import).toEqual(importCapability);
  });

  it("rejects malformed smart import declarations", () => {
    const importCapability: PluginImportCapability = {
      formats: ["txt", "csv", "xlsx"],
      maxFileBytes: IMPORT_MAX_FILE_BYTES,
      maxTextChars: IMPORT_MAX_TEXT_CHARS,
      maxItems: IMPORT_MAX_ITEMS,
      targets: [
        { key: "tags", previewPath: "/v3/tags/import/preview", bulkPath: "/v3/tags/bulk" },
      ],
    };
    const withImport = (patch: Partial<PluginImportCapability>): PluginManifest => ({
      ...manifest,
      import: { ...importCapability, ...patch },
    });

    expect(() =>
      createPluginCatalog([withImport({ formats: ["txt", "pdf" as never] })]),
    ).toThrow(/import/);
    expect(() => createPluginCatalog([withImport({ formats: [] })])).toThrow(/import/);
    expect(() => createPluginCatalog([withImport({ targets: [] })])).toThrow(/import/);
    expect(() =>
      createPluginCatalog([
        withImport({
          targets: [
            { key: "tags", previewPath: "/v3/tags/import/preview", bulkPath: "/v3/tags/bulk" },
            { key: "tags", previewPath: "/v3/other/import/preview", bulkPath: "/v3/other/bulk" },
          ],
        }),
      ]),
    ).toThrow(/import/);
    expect(() =>
      createPluginCatalog([
        withImport({
          targets: [{ key: "", previewPath: "/v3/tags/import/preview", bulkPath: "/v3/tags/bulk" }],
        }),
      ]),
    ).toThrow(/import/);
    expect(() =>
      createPluginCatalog([
        withImport({
          targets: [{ key: "tags", previewPath: "/api/tags", bulkPath: "/v3/tags/bulk" }],
        }),
      ]),
    ).toThrow(/import/);
    expect(() =>
      createPluginCatalog([
        withImport({
          targets: [{ key: "tags", previewPath: "/v3/tags/import/preview", bulkPath: "/api/tags" }],
        }),
      ]),
    ).toThrow(/import/);
    expect(() => createPluginCatalog([withImport({ maxFileBytes: 0 })])).toThrow(/import/);
    expect(() => createPluginCatalog([withImport({ maxTextChars: -1 })])).toThrow(/import/);
    expect(() => createPluginCatalog([withImport({ maxItems: 1.5 })])).toThrow(/import/);
    expect(() =>
      createPluginCatalog([withImport({ maxFileBytes: IMPORT_MAX_FILE_BYTES + 1 })]),
    ).toThrow(/import/);
    expect(() =>
      createPluginCatalog([withImport({ maxTextChars: IMPORT_MAX_TEXT_CHARS + 1 })]),
    ).toThrow(/import/);
    expect(() => createPluginCatalog([withImport({ maxItems: IMPORT_MAX_ITEMS + 1 })])).toThrow(
      /import/,
    );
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

  it("validates stage and artifact contracts", () => {
    expect(() => createPluginCatalog([manifest])).not.toThrow();
    expect(() => createPluginCatalog([{ ...manifest, stage: true }])).not.toThrow();
    expect(() => createPluginCatalog([{ ...manifest, stage: false }])).not.toThrow();
    expect(() =>
      createPluginCatalog([{ ...manifest, stage: "yes" as never }]),
    ).toThrow(/stage/);
    expect(() =>
      createPluginCatalog([{ ...manifest, inputs: [{ ...sourceInput, key: "" }] }]),
    ).toThrow(/inputs/);
    expect(() =>
      createPluginCatalog([{ ...manifest, inputs: [{ ...sourceInput, type: "" }] }]),
    ).toThrow(/inputs/);
    expect(() =>
      createPluginCatalog([{ ...manifest, inputs: [{ ...sourceInput, schemaVersion: "" }] }]),
    ).toThrow(/inputs/);
    expect(() =>
      createPluginCatalog([{ ...manifest, outputs: [{ ...irOutput, required: "yes" as never }] }]),
    ).toThrow(/outputs/);
    expect(() =>
      createPluginCatalog([
        { ...manifest, outputs: [{ ...irOutput, cardinality: "two" as never }] },
      ]),
    ).toThrow(/outputs/);
    expect(() =>
      createPluginCatalog([{ ...manifest, outputs: [irOutput, irOutput] }]),
    ).toThrow(/duplicate/);
  });
});

describe("allowAllPluginGate", () => {
  it("allows every namespace and plugin", async () => {
    await expect(allowAllPluginGate.isEnabled(1, "demo")).resolves.toBe(true);
    await expect(allowAllPluginGate.isAnyEnabled(1, ["demo"])).resolves.toBe(true);
    await expect(allowAllPluginGate.requireEnabled(1, "demo")).resolves.toBeUndefined();
  });
});
