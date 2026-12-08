import { describe, expect, it } from "vitest";
import { createPluginRegistry } from "@corekg/framework";
import { validateProfileStages } from "../src/domain/profile.js";
import { compilePlan } from "../src/domain/plan.js";

function registry() {
  const r = createPluginRegistry();
  r.register({ name: "parser-router", version: "1.0.0", kind: "parser", configSchema: undefined, inputs: ["source"], outputs: ["ir"], supports: ["text"] }, { handle: async () => {} });
  r.register({ name: "passage.index", version: "1.0.0", kind: "index", configSchema: undefined, inputs: ["ir"], outputs: ["passages"], supports: ["text"] }, { handle: async () => {} });
  r.register({ name: "document.publish", version: "1.0.0", kind: "publisher", configSchema: undefined, inputs: ["passages"], outputs: [], supports: ["text", "excel"] }, { handle: async () => {} });
  r.register({ name: "text.transform", version: "1.0.0", kind: "transform", configSchema: undefined, inputs: ["ir"], outputs: ["ir"], supports: ["text", "excel"] }, { handle: async () => {} });
  return r;
}

describe("validateProfileStages", () => {
  it("accepts parser→index→publisher", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "parser-router@1.0.0", config: {} },
      { kind: "index", plugin: "passage.index@1.0.0", config: {} },
      { kind: "publisher", plugin: "document.publish@1.0.0", config: {} },
    ], "text", registry())).not.toThrow();
  });
  it("rejects unknown plugin", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "nope@1", config: {} },
      { kind: "publisher", plugin: "document.publish@1.0.0", config: {} },
    ], "text", registry())).toThrow(/unknown plugin/);
  });
  it("rejects index in excel profile", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "parser-router@1.0.0", config: {} },
      { kind: "index", plugin: "passage.index@1.0.0", config: {} },
      { kind: "publisher", plugin: "document.publish@1.0.0", config: {} },
    ], "excel", registry())).toThrow(/supports/);
  });
  it("enforces stage order, counts and manifest kind", () => {
    const reg = registry();
    const parser = { kind: "parser" as const, plugin: "parser-router@1.0.0", config: {} };
    const index = { kind: "index" as const, plugin: "passage.index@1.0.0", config: {} };
    const publisher = { kind: "publisher" as const, plugin: "document.publish@1.0.0", config: {} };
    expect(() => validateProfileStages([index, parser, publisher], "text", reg)).toThrow(/first/);
    expect(() => validateProfileStages([parser, publisher, index], "text", reg)).toThrow(/last/);
    expect(() => validateProfileStages([parser, parser, publisher], "text", reg)).toThrow(/exactly one parser/);
    expect(() => validateProfileStages([parser, index, index, publisher], "text", reg)).toThrow(/at most one index/);
    expect(() => validateProfileStages([
      parser,
      { kind: "publisher", plugin: "passage.index@1.0.0", config: {} },
    ], "text", reg)).toThrow(/is a index, not publisher/);
  });
  it("rejects transform in excel profile", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "parser-router@1.0.0", config: {} },
      { kind: "transform", plugin: "text.transform@1.0.0", config: {} },
      { kind: "publisher", plugin: "document.publish@1.0.0", config: {} },
    ], "excel", registry())).toThrow(/excel profile supports only parser and publisher/);
  });
  it("rejects plugin whose manifest does not support excel", () => {
    expect(() => validateProfileStages([
      { kind: "parser", plugin: "parser-router@1.0.0", config: {} },
      { kind: "publisher", plugin: "document.publish@1.0.0", config: {} },
    ], "excel", registry())).toThrow(/plugin parser-router@1\.0\.0 supports \[text\], not excel/);
  });
});

describe("compilePlan", () => {
  it("keeps stage order and version", () => {
    const plan = compilePlan({ id: 1, publicId: "p", orgId: 1, spaceId: 2, name: "default", version: 3, contentKind: "text", stages: [], isDefault: true });
    expect(plan.profileVersion).toBe(3);
    expect(plan.stages).toHaveLength(0);
  });
});
