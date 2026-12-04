import { describe, expect, it } from "vitest";
import { createId, isPublicId, withPublicIdRetry } from "../src/index.js";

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

describe("withPublicIdRetry", () => {
  it("retries a public_id collision with a fresh id", async () => {
    let calls = 0;
    const id = await withPublicIdRetry(async (publicId) => {
      calls += 1;
      return calls < 3 ? undefined : publicId;
    });
    expect(calls).toBe(3);
    expect(isPublicId(id)).toBe(true);
  });

  it("gives up after three collisions", async () => {
    let calls = 0;
    await expect(
      withPublicIdRetry(async () => {
        calls += 1;
        return undefined;
      }),
    ).rejects.toThrow("unique public id");
    expect(calls).toBe(3);
  });

  it("does not retry other errors", async () => {
    let calls = 0;
    await expect(
      withPublicIdRetry(async () => {
        calls += 1;
        throw new Error("connection reset");
      }),
    ).rejects.toThrow("connection reset");
    expect(calls).toBe(1);
  });

  it("returns the first successful insert", async () => {
    const id = await withPublicIdRetry(async (publicId) => publicId);
    expect(isPublicId(id)).toBe(true);
  });
});
