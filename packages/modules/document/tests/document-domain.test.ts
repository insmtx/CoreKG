import { describe, expect, it } from "vitest";
import {
  canMarkParsed,
  canSwitchCurrent,
  isPurgeable,
  nextVersionNo,
  storageKeyOf,
} from "../src/domain/document.js";

describe("document domain", () => {
  it("only parses a version that has not finished", () => {
    expect(canMarkParsed("uploaded")).toBe(true);
    expect(canMarkParsed("parsing")).toBe(true);
    expect(canMarkParsed("parsed")).toBe(false);
    expect(canMarkParsed("failed")).toBe(false);
  });

  it("switches current only for an indexed active version", () => {
    expect(canSwitchCurrent({ indexStatus: "indexed", status: "active" })).toBe(true);
    expect(canSwitchCurrent({ indexStatus: "pending", status: "active" })).toBe(false);
    expect(canSwitchCurrent({ indexStatus: "failed", status: "active" })).toBe(false);
    expect(canSwitchCurrent({ indexStatus: "indexed", status: "superseded" })).toBe(false);
    expect(canSwitchCurrent({ indexStatus: "indexed", status: "invalid" })).toBe(false);
  });

  it("requires a full 24 hours after soft delete unless forced", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    expect(isPurgeable(null, now)).toBe(false);
    expect(isPurgeable(new Date("2026-12-03T12:00:01Z"), now)).toBe(false);
    expect(isPurgeable(new Date("2026-12-03T12:00:00Z"), now)).toBe(true);
    expect(isPurgeable(new Date("2026-12-03T11:59:00Z"), now)).toBe(true);
  });

  it("appends version numbers after the largest existing", () => {
    expect(nextVersionNo([])).toBe(1);
    expect(nextVersionNo([1, 2])).toBe(3);
    expect(nextVersionNo([2, 7, 3])).toBe(8);
  });

  it("keeps only the base name in the object key", () => {
    expect(
      storageKeyOf({
        orgId: 1,
        namespaceId: 2,
        documentKey: 3,
        versionNo: 4,
        fileName: "../../etc/passwd",
      }),
    ).toBe("org/1/space/2/documents/3/v4/passwd");
    expect(
      storageKeyOf({
        orgId: 1,
        namespaceId: 2,
        documentKey: 3,
        versionNo: 4,
        fileName: "C:\\temp\\report.pdf",
      }),
    ).toBe("org/1/space/2/documents/3/v4/report.pdf");
    expect(
      storageKeyOf({
        orgId: 1,
        namespaceId: 2,
        documentKey: 3,
        versionNo: 4,
        fileName: "..",
      }),
    ).toBe("org/1/space/2/documents/3/v4/file");
  });
});
