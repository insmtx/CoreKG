import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginCatalog, type Db } from "@corekg/framework";
import { createNamespacePluginGate } from "../src/application/gate.js";
import { hashPluginConfig } from "../src/domain/namespace-plugin.js";

const catalog = createPluginCatalog([
  {
    key: "demo",
    version: "1.0.0",
    kinds: ["capability"],
    configSchema: z.strictObject({}),
    inputs: [],
    outputs: [],
    resourceTypes: ["demo_resource"],
    defaultEnabled: true,
  },
  {
    key: "off",
    version: "1.0.0",
    kinds: ["capability"],
    configSchema: z.strictObject({}),
    inputs: [],
    outputs: [],
    resourceTypes: ["off_resource"],
    defaultEnabled: false,
  },
]);

// Sequential row results, one per gate query, so each call sees its own answer.
let script: { enabled: boolean }[][] = [];
const db = {
  getExecutor() {
    return this;
  },
  withPlugins() {
    return this;
  },
  transformQuery: (node: unknown) => node,
  compileQuery: (node: unknown) => node,
  executeQuery: async () => ({ rows: script.shift() ?? [], numAffectedRows: 0n }),
} as unknown as Db;
const gate = createNamespacePluginGate({ db, catalog });

describe("createNamespacePluginGate", () => {
  it("uses catalog defaults when no active row exists", async () => {
    script = [];
    expect(await gate.isEnabled(2, "demo")).toBe(true);
    expect(await gate.isEnabled(2, "off")).toBe(false);
  });

  it("returns false for unknown keys without querying", async () => {
    script = [[{ enabled: true }]];
    expect(await gate.isEnabled(2, "no.such.plugin")).toBe(false);
    expect(await gate.isAnyEnabled(2, ["no.such.plugin"])).toBe(false);
    expect(script).toHaveLength(1);
  });

  it("reads the active row on every call (no cache)", async () => {
    script = [[{ enabled: false }], [{ enabled: true }]];
    expect(await gate.isEnabled(2, "demo")).toBe(false);
    expect(await gate.isEnabled(2, "demo")).toBe(true);
  });

  it("isAnyEnabled is true when any key is enabled", async () => {
    script = [[{ enabled: false }], [{ enabled: true }]];
    expect(await gate.isAnyEnabled(2, ["demo", "off"])).toBe(true);
  });

  it("requireEnabled throws 409 plugin_disabled for disabled and unknown keys", async () => {
    script = [[{ enabled: false }]];
    await expect(gate.requireEnabled(2, "demo")).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:demo",
    });
    await expect(gate.requireEnabled(2, "no.such.plugin")).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
    });
    script = [[{ enabled: true }]];
    await expect(gate.requireEnabled(2, "demo")).resolves.toBeUndefined();
  });

  it("hashes config with sha256 over its JSON form", () => {
    const sha = (value: string): string => createHash("sha256").update(value).digest("hex");
    expect(hashPluginConfig({ b: 1, a: 2 })).toBe(sha(JSON.stringify({ b: 1, a: 2 })));
    expect(hashPluginConfig(undefined)).toBe(sha("{}"));
  });
});
