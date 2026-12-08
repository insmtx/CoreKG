import { describe, expect, it } from "vitest";
import { contentKindOf } from "../src/domain/parser-router.js";

describe("contentKindOf", () => {
  it("returns undefined for unsupported input", () => {
    expect(contentKindOf({ mimeType: "image/png", fileName: "a.png" })).toBeUndefined();
  });

  it("maps a pdf to text", () => {
    expect(contentKindOf({ mimeType: "application/pdf", fileName: "a.pdf" })).toBe("text");
  });

  it("maps a spreadsheet to excel", () => {
    expect(
      contentKindOf({
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileName: "a.xlsx",
      }),
    ).toBe("excel");
  });

  it("maps text/plain to text", () => {
    expect(contentKindOf({ mimeType: "text/plain", fileName: "a.txt" })).toBe("text");
  });
});
