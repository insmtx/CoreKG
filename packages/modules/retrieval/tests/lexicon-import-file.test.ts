import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readImportText } from "@corekg/framework";

const readLexiconImportText = (fileName: string, body: Buffer): Promise<string> =>
  readImportText(fileName, body, { errorPrefix: "lexicon_import" });

const errorOf = async (run: () => Promise<unknown>): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("readLexiconImportText", () => {
  it("reads txt files as-is", async () => {
    const text = await readLexiconImportText(
      "words.TXT",
      Buffer.from("知识库 文档库\n税 tax"),
    );
    expect(text).toBe("知识库 文档库\n税 tax");
  });

  it("converts CSV cells into tab-separated text", async () => {
    const text = await readLexiconImportText(
      "words.CSV",
      Buffer.from("word,child\n知识库,文档库\n"),
    );
    expect(text).toContain("word\tchild");
    expect(text).toContain("知识库\t文档库");
  });

  it("reads xlsx workbooks", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Sheet1");
    sheet.addRow(["word", "child"]);
    sheet.addRow(["知识库", "文档库"]);
    const body = Buffer.from(await workbook.xlsx.writeBuffer());
    const text = await readLexiconImportText("words.xlsx", body);
    expect(text).toContain("word\tchild");
    expect(text).toContain("知识库\t文档库");
  });

  it("rejects unsupported extensions", async () => {
    expect(
      await errorOf(() => readLexiconImportText("words.pdf", Buffer.from("pdf"))),
    ).toMatchObject({
      status: 400,
      message: "lexicon_import_file_unsupported",
    });
  });

  it("rejects empty files", async () => {
    expect(
      await errorOf(() => readLexiconImportText("words.txt", Buffer.alloc(0))),
    ).toMatchObject({
      status: 400,
      message: "lexicon_import_file_empty",
    });
    expect(
      await errorOf(() => readLexiconImportText("words.txt", Buffer.from("  \n "))),
    ).toMatchObject({
      status: 400,
      message: "lexicon_import_file_empty",
    });
  });

  it("rejects corrupted xlsx files", async () => {
    expect(
      await errorOf(() => readLexiconImportText("words.xlsx", Buffer.from("not a workbook"))),
    ).toMatchObject({
      status: 400,
      message: "lexicon_import_file_unreadable",
    });
  });

  it("rejects files over 1MB", async () => {
    expect(
      await errorOf(() =>
        readLexiconImportText("words.txt", Buffer.alloc(1024 * 1024 + 1, "a")),
      ),
    ).toMatchObject({
      status: 400,
      message: "lexicon_import_file_too_large",
    });
  });

  it("rejects extracted text over 20000 characters", async () => {
    expect(
      await errorOf(() =>
        readLexiconImportText("words.txt", Buffer.from("a".repeat(20_001))),
      ),
    ).toMatchObject({
      status: 400,
      message: "lexicon_import_text_too_long",
    });
  });
});
