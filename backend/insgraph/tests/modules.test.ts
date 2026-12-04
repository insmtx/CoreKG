import { describe, expect, it } from "vitest";
import { createInsgraphModules } from "../src/assembly.js";

describe("insgraph assembly", () => {
  it("registers the graph stack in dependency order", () => {
    expect(createInsgraphModules().map((module) => module.name)).toEqual([
      "gateway",
      "tenancy",
      "permission",
      "semantic",
      "curation",
      "model-gateway",
      "extraction",
    ]);
  });
});
