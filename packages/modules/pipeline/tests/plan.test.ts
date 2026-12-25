import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginCatalog } from "@corekg/framework";
import { validateProfileStages } from "../src/domain/profile.js";
import { compilePlan } from "../src/domain/plan.js";

function catalog() {
  return createPluginCatalog([
    {
      key: "parser-router",
      version: "1.0.0",
      kinds: ["parser"],
      configSchema: z.strictObject({
        chain: z.array(z.enum(["mineru", "plaintext", "excel"])).min(1),
      }),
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
      supports: ["text", "excel"],
    },
    {
      key: "passage.index",
      version: "1.0.0",
      kinds: ["index"],
      configSchema: z.strictObject({
        chunkerVersion: z.enum(["v1", "heading-v1", "window-v1"]).default("v1"),
        modelProfileId: z.number().int().positive().optional(),
      }),
      inputs: [
        {
          key: "ir",
          type: "corekg.document.ir",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      outputs: [
        {
          key: "passages",
          type: "corekg.passages",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      supports: ["text"],
    },
    {
      key: "passage.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      configSchema: z.strictObject({}),
      inputs: [
        {
          key: "passages",
          type: "corekg.passages",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      outputs: [],
      supports: ["text", "excel"],
    },
  ]);
}

describe("validateProfileStages", () => {
  it("accepts parser→index→publisher", () => {
    expect(() =>
      validateProfileStages(
        [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["mineru", "plaintext"] } },
          { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "heading-v1" } },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "text",
        catalog(),
      ),
    ).not.toThrow();
  });
  it("rejects unknown plugin", () => {
    expect(() =>
      validateProfileStages(
        [
          { kind: "parser", plugin: "nope@1", config: {} },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "text",
        catalog(),
      ),
    ).toThrow(/unknown plugin/);
  });
  it("rejects invalid plugin config", () => {
    expect(() =>
      validateProfileStages(
        [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: [] } },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "text",
        catalog(),
      ),
    ).toThrow(/invalid config/);
  });
  it("rejects an unsupported chunker strategy", () => {
    expect(() =>
      validateProfileStages(
        [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["mineru"] } },
          { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "v9" } },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "text",
        catalog(),
      ),
    ).toThrow(/invalid config/);
  });
  it("rejects index in excel profile", () => {
    expect(() =>
      validateProfileStages(
        [
          { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["excel"] } },
          { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "heading-v1" } },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "excel",
        catalog(),
      ),
    ).toThrow(/supports/);
  });
  it("rejects kind mismatch and missing parser/publisher", () => {
    expect(() =>
      validateProfileStages(
        [
          { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "v1" } },
          { kind: "index", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "text",
        catalog(),
      ),
    ).toThrow(/profile_invalid/);
    expect(() =>
      validateProfileStages(
        [
          { kind: "parser", plugin: "passage.publish@1.0.0", config: {} },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "text",
        catalog(),
      ),
    ).toThrow(/kind mismatch/);
  });
});

describe("compilePlan", () => {
  it("keeps stage order and version", () => {
    const plan = compilePlan({
      id: 1,
      publicId: "p",
      orgId: 1,
      namespaceId: 2,
      name: "default",
      version: 3,
      contentKind: "text",
      stages: [],
      isDefault: true,
    });
    expect(plan.profileVersion).toBe(3);
    expect(plan.stages).toHaveLength(0);
  });
});
