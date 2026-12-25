import { describe, expect, it } from "vitest";
import { compilePlan } from "../src/domain/plan.js";

describe("compilePlan", () => {
  it("keeps stage order and version", () => {
    const plan = compilePlan({
      id: 1,
      publicId: "p",
      orgId: 1,
      namespaceId: 2,
      name: "default",
      version: 3,
      purpose: "document_ingestion",
      contentKind: "text",
      stages: [],
      isDefault: true,
    });
    expect(plan.profileVersion).toBe(3);
    expect(plan.stages).toHaveLength(0);
  });
});
