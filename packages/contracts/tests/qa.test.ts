import { describe, expect, it } from "vitest";
import {
  qaPairBulkCreateSchema,
  qaPairCreateSchema,
  qaPairSetEnabledSchema,
  qaPairSmartImportPreviewSchema,
  qaPairUpdateSchema,
} from "../src/index.js";

describe("qa pair contracts", () => {
  it("validates create input", () => {
    expect(
      qaPairCreateSchema.safeParse({ namespace_id: "ns1", question: "q", answer: "a" }).success,
    ).toBe(true);
    expect(
      qaPairCreateSchema.safeParse({ namespace_id: "ns1", question: "", answer: "a" }).success,
    ).toBe(false);
    expect(
      qaPairCreateSchema.safeParse({ namespace_id: "ns1", question: "q", answer: " " }).success,
    ).toBe(false);
  });

  it("validates bulk and enabled inputs", () => {
    expect(
      qaPairBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: Array.from({ length: 201 }, () => ({ question: "q", answer: "a" })),
      }).success,
    ).toBe(false);
    expect(
      qaPairBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [{ question: "q", answer: "a" }],
      }).success,
    ).toBe(true);
    expect(
      qaPairBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [
          {
            question: "q",
            answer: "a",
            source_document_public_id: "doc1",
            source_sheet_public_id: "sheet1",
            source_row: 5,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      qaPairBulkCreateSchema.safeParse({
        namespace_id: "ns1",
        items: [{ question: "q", answer: "a", source_row: 2 }],
      }).success,
    ).toBe(false);
    expect(
      qaPairSetEnabledSchema.safeParse({ namespace_id: "ns1", ids: [], enabled: true }).success,
    ).toBe(false);
    expect(
      qaPairSetEnabledSchema.safeParse({ namespace_id: "ns1", ids: ["p1"], enabled: false })
        .success,
    ).toBe(true);
  });

  it("validates update including sub question patches", () => {
    expect(qaPairUpdateSchema.safeParse({ question: "new" }).success).toBe(true);
    expect(
      qaPairUpdateSchema.safeParse({
        sub_questions: [
          { id: "s1", question: "keep", deleted: false },
          { question: "new" },
          { id: "s2", question: "drop", deleted: true },
        ],
      }).success,
    ).toBe(true);
    expect(
      qaPairUpdateSchema.safeParse({ sub_questions: [{ question: "" }] }).success,
    ).toBe(false);
  });

  it("validates smart import preview input", () => {
    const parsed = qaPairSmartImportPreviewSchema.safeParse({
      namespace_id: "ns1",
      text: "  question answer  ",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.text).toBe("question answer");
    }
    expect(
      qaPairSmartImportPreviewSchema.safeParse({ namespace_id: "ns1", text: "   " }).success,
    ).toBe(false);
    expect(
      qaPairSmartImportPreviewSchema.safeParse({
        namespace_id: "ns1",
        text: "a".repeat(20_001),
      }).success,
    ).toBe(false);
    expect(
      qaPairSmartImportPreviewSchema.safeParse({ namespace_id: "", text: "x" }).success,
    ).toBe(false);
  });
});
