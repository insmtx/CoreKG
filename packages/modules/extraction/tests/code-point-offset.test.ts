import { describe, expect, it } from "vitest";
import {
  codePointLength,
  codePointSlice,
  locateQuote,
  verifyEvidenceSpan,
} from "@corekg/contracts";

describe("code point helpers", () => {
  it("counts and slices by code point, not UTF-16 unit", () => {
    expect(codePointLength("a😀中")).toBe(3);
    expect("a😀中".length).toBe(4); // UTF-16 would be wrong here
    expect(codePointSlice("a😀中", 1, 3)).toBe("😀中");
    expect(codePointSlice("a😀中", 0, 1)).toBe("a");
    expect(codePointSlice("a😀中", 2, 3)).toBe("中");
  });

  it("handles combining characters as distinct code points", () => {
    // "e" + combining acute accent: two code points, one grapheme.
    const text = "cafe\u0301!";
    expect(codePointLength(text)).toBe(6);
    expect(codePointSlice(text, 3, 5)).toBe("e\u0301");
  });

  it("locates the first occurrence in code point offsets", () => {
    expect(locateQuote("a😀中", "😀中")).toBe(1);
    expect(locateQuote("中文中文", "中文")).toBe(0);
    expect(locateQuote("a😀b😀", "😀")).toBe(1);
    expect(locateQuote("abc", "z")).toBeNull();
    expect(locateQuote("abc", "")).toBeNull();
  });
});

describe("verifyEvidenceSpan", () => {
  it("verifies the brief example: quote 😀中 in a😀中 at [1,3)", () => {
    expect(
      verifyEvidenceSpan({ passageContent: "a😀中", quote: "😀中", startOffset: 1, endOffset: 3 }),
    ).toEqual({ ok: true, start_offset: 1, end_offset: 3 });
  });

  it("locates the quote when offsets are omitted", () => {
    expect(verifyEvidenceSpan({ passageContent: "a😀中", quote: "😀中" })).toEqual({
      ok: true,
      start_offset: 1,
      end_offset: 3,
    });
    expect(verifyEvidenceSpan({ passageContent: "中文中文", quote: "中文" })).toEqual({
      ok: true,
      start_offset: 0,
      end_offset: 2,
    });
  });

  it("rejects a missing or empty quote", () => {
    expect(verifyEvidenceSpan({ passageContent: "abc" })).toEqual({
      ok: false,
      code: "quote_missing",
    });
    expect(verifyEvidenceSpan({ passageContent: "abc", quote: "" })).toEqual({
      ok: false,
      code: "quote_missing",
    });
  });

  it("rejects invalid offsets", () => {
    expect(
      verifyEvidenceSpan({ passageContent: "abc", quote: "b", startOffset: 2, endOffset: 1 }),
    ).toEqual({ ok: false, code: "invalid_offset" });
    expect(
      verifyEvidenceSpan({ passageContent: "abc", quote: "b", startOffset: -1, endOffset: 1 }),
    ).toEqual({ ok: false, code: "invalid_offset" });
    expect(
      verifyEvidenceSpan({ passageContent: "abc", quote: "b", startOffset: 0.5, endOffset: 1.5 }),
    ).toEqual({ ok: false, code: "invalid_offset" });
    expect(
      verifyEvidenceSpan({ passageContent: "abc", quote: "b", startOffset: 1 }),
    ).toEqual({ ok: false, code: "invalid_offset" });
  });

  it("rejects out-of-range offsets using code point length", () => {
    // UTF-16 length is 4; code point length is 3, so end=4 is out of range.
    expect(
      verifyEvidenceSpan({ passageContent: "a😀中", quote: "中", startOffset: 2, endOffset: 4 }),
    ).toEqual({ ok: false, code: "offset_out_of_range" });
  });

  it("rejects a quote that does not match the slice", () => {
    expect(
      verifyEvidenceSpan({ passageContent: "a😀中", quote: "a😀", startOffset: 1, endOffset: 3 }),
    ).toEqual({ ok: false, code: "quote_mismatch" });
  });

  it("reports quote_not_found when the quote is absent", () => {
    expect(verifyEvidenceSpan({ passageContent: "abc", quote: "z" })).toEqual({
      ok: false,
      code: "quote_not_found",
    });
  });
});
