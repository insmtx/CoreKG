import { describe, expect, it } from "vitest";
import { createId, isPublicId } from "../src/index.js";

describe("createId", () => {
  it("creates 12-character base62 ids", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 5000; i += 1) {
      const id = createId();
      expect(id).toMatch(/^[0-9A-Za-z]{12}$/);
      expect(isPublicId(id)).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(5000);
  });

  it("rejects non-public ids", () => {
    expect(isPublicId("short")).toBe(false);
    expect(isPublicId("0123456789ab!")).toBe(false);
    expect(isPublicId("0123456789ab")).toBe(true);
  });
});
