import { describe, expect, it } from "vitest";
import { modules } from "../src/modules.js";

describe("insgraph assembly", () => {
  it("registers the graph stack in dependency order", () => {
    expect(modules.map((module) => module.name)).toEqual([
      "gateway",
      "tenancy",
      "permission",
      "plugin",
      "model-gateway",
      "semantic",
      "extraction",
      "curation",
    ]);
  });
});
