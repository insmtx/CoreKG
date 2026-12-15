import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPluginRegistry } from "@corekg/framework";
import { validateProfileStages } from "../src/domain/profile.js";
import { compilePlan } from "../src/domain/plan.js";

function registry() {
  const r = createPluginRegistry();
  r.register(
    {
      name: "parser-router",
      version: "1.0.0",
      kind: "parser",
      configSchema: z.object({
        chain: z.array(z.enum(["mineru", "plaintext", "excel"])).min(1),
      }),
      inputs: ["source"],
      outputs: ["ir"],
      supports: ["text", "excel"],
    },
    { handle: async () => {} },
  );
  r.register(
    {
      name: "passage.index",
      version: "1.0.0",
      kind: "index",
      configSchema: z.object({
        chunkerVersion: z.string().min(1),
        modelProfileId: z.number().int().positive().optional(),
      }),
      inputs: ["ir"],
      outputs: ["passages"],
      supports: ["text"],
    },
    { handle: async () => {} },
  );
  r.register(
    {
      name: "passage.publish",
      version: "1.0.0",
      kind: "publisher",
      configSchema: z.object({}),
      inputs: ["passages"],
      outputs: [],
      supports: ["text", "excel"],
    },
    { handle: async () => {} },
  );
  return r;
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
        registry(),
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
        registry(),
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
        registry(),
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
        registry(),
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
        registry(),
      ),
    ).toThrow(/profile_invalid/);
    expect(() =>
      validateProfileStages(
        [
          { kind: "parser", plugin: "passage.publish@1.0.0", config: {} },
          { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
        ],
        "text",
        registry(),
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
      spaceId: 2,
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
