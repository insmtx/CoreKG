import { describe, expect, it } from "vitest";
import { documentIrSchema, type DocumentIr, type IrBlock } from "@corekg/contracts";
import {
  buildLegacyPassages,
  buildPassages,
  buildV2Passages,
} from "../src/application/chunker.js";
import { MAX_CHUNK_TOKENS } from "../src/domain/passage.js";

type BlockInput = Partial<Omit<IrBlock, "id" | "order">> & { type: IrBlock["type"] };

function ir(blocks: BlockInput[]): DocumentIr {
  return documentIrSchema.parse({
    ir_version: "1.0",
    document_version_id: 1,
    metadata: {
      title: "Guide",
      language: "zh",
      page_count: 10,
      parser: "test",
      parser_version: "1",
      partial: false,
    },
    blocks: blocks.map((block, index) => ({
      id: `b${index + 1}`,
      order: index + 1,
      text: "",
      location: { page: 1, bbox: [0, 0, 10, 10] },
      ...block,
    })),
  });
}

describe("buildPassages", () => {
  it("drops headers and footers", () => {
    const passages = buildPassages(
      ir([
        { type: "header", text: "ACME" },
        { type: "paragraph", text: "hello" },
        { type: "footer", text: "page 1" },
      ]),
    );
    expect(passages).toHaveLength(1);
    expect(passages[0]!.content).toBe("hello");
    expect(passages[0]!.blockRefs).toEqual(["b2"]);
  });

  it("builds coarse heading paths and keeps exact body text without synthetic heading lines", () => {
    const passages = buildPassages(
      ir([
        { type: "heading", level: 1, text: "A" },
        { type: "paragraph", text: "a" },
        { type: "heading", level: 2, text: "B" },
        { type: "paragraph", text: "b" },
        { type: "heading", level: 1, text: "C" },
        { type: "paragraph", text: "c" },
      ]),
    );
    expect(passages.map((passage) => passage.headingPath)).toEqual([["A"], ["A", "B"], ["C"]]);
    expect(passages.map((passage) => passage.content)).toEqual(["a", "b", "c"]);
    expect(passages.map((passage) => passage.sectionNo)).toEqual([1, 2, 3]);
  });

  it("groups deep subheadings as inline text instead of tiny passages", () => {
    const passages = buildPassages(
      ir([
        { type: "heading", level: 1, text: "第三部分" },
        { type: "heading", level: 2, text: "一、HSE要求及质量保证" },
        { type: "heading", level: 3, text: "1 HSE要求" },
        { type: "paragraph", text: "1) 配齐安全标识。" },
        { type: "heading", level: 3, text: "2 质量保证" },
        { type: "list", text: "1) 供方必须严格按要求制造。" },
        { type: "list", text: "2) 试验大纲逐项试验。" },
      ]),
    );
    expect(passages).toHaveLength(1);
    expect(passages[0]!.headingPath).toEqual(["第三部分", "一、HSE要求及质量保证"]);
    expect(passages[0]!.content).toBe(
      "1 HSE要求\n1) 配齐安全标识。\n2 质量保证\n1) 供方必须严格按要求制造。\n2) 试验大纲逐项试验。",
    );
    expect(passages[0]!.chunkerVersion).toBe("v3");
  });

  it("keeps table and figure blocks in their own chunks", () => {
    const passages = buildPassages(
      ir([
        { type: "paragraph", text: "Intro" },
        {
          type: "table",
          table: { header_rows: 1, cells: [["a", "b"], ["1", "2"]] },
        },
        { type: "figure", figure: { storage_uri: "s3://f.png", caption: "A chart" } },
      ]),
    );
    expect(passages.map((passage) => passage.contentType)).toEqual([
      "text",
      "table",
      "figure",
    ]);
    expect(passages.map((passage) => passage.content)).toEqual([
      "Intro",
      "a | b\n1 | 2",
      "A chart",
    ]);
    expect(passages.map((passage) => passage.blockRefs)).toEqual([["b1"], ["b2"], ["b3"]]);
  });

  it("keeps consecutive list items together in one passage without repeating the heading", () => {
    const passages = buildPassages(
      ir([
        { type: "heading", level: 1, text: "HSE" },
        { type: "paragraph", text: "Intro" },
        { type: "list", text: "1) first item" },
        { type: "list", text: "2) second item" },
        { type: "paragraph", text: "Outro" },
      ]),
    );
    expect(passages).toHaveLength(1);
    expect(passages[0]!.headingPath).toEqual(["HSE"]);
    expect(passages[0]!.content).toBe(
      "Intro\n1) first item\n2) second item\nOutro",
    );
  });

  it("frozen v2 still splits each list item into its own passage with the heading line", () => {
    const passages = buildV2Passages(
      ir([
        { type: "heading", level: 1, text: "HSE" },
        { type: "list", text: "1) first item" },
        { type: "list", text: "2) second item" },
      ]),
    );
    expect(passages.map((passage) => passage.content)).toEqual([
      "HSE\n1) first item",
      "HSE\n2) second item",
    ]);
    expect(passages.map((passage) => passage.chunkerVersion)).toEqual(["v2", "v2"]);
  });

  it("keeps formula blocks in their own chunk", () => {
    const passages = buildPassages(
      ir([
        { type: "paragraph", text: "Intro" },
        { type: "formula", text: "E = mc^2" },
        { type: "paragraph", text: "After" },
      ]),
    );
    expect(passages[0]!.chunks.map((chunk) => chunk.content)).toEqual([
      "Intro",
      "E = mc^2",
      "After",
    ]);
  });

  it("splits a long paragraph into chunks below the token budget", () => {
    const passages = buildPassages(ir([{ type: "paragraph", text: "a".repeat(3000) }]));
    const chunks = passages[0]!.chunks;
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
    }
    expect(chunks.map((chunk) => chunk.sequence)).toEqual(chunks.map((_, index) => index));
  });

  it("repeats table header rows in every split part", () => {
    const cells = [["item", "amount"]];
    for (let index = 0; index < 300; index += 1) {
      cells.push([`row ${index}`, "x".repeat(40)]);
    }
    const passages = buildPassages(
      ir([{ type: "table", table: { header_rows: 1, cells } }]),
    );
    const chunks = passages[0]!.chunks;
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.startsWith("item | amount")).toBe(true);
      expect(chunk.tokenCount).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
    }
  });

  it("skips heading-only sections", () => {
    const passages = buildPassages(
      ir([
        { type: "heading", level: 1, text: "Empty" },
        { type: "heading", level: 2, text: "Real" },
        { type: "paragraph", text: "body" },
      ]),
    );
    expect(passages).toHaveLength(1);
    expect(passages[0]!.headingPath).toEqual(["Empty", "Real"]);
  });

  it("tracks the page range and first bbox", () => {
    const passages = buildPassages(
      ir([
        { type: "paragraph", text: "first", location: { page: 2, bbox: [1, 2, 3, 4] } },
        { type: "paragraph", text: "second", location: { page: 5, bbox: [5, 6, 7, 8] } },
      ]),
    );
    expect(passages[0]!.pageStart).toBe(2);
    expect(passages[0]!.pageEnd).toBe(5);
    expect(passages[0]!.firstBbox).toEqual([1, 2, 3, 4]);
  });

  it("returns nothing when only headers and footers survive", () => {
    expect(
      buildPassages(
        ir([
          { type: "header", text: "top" },
          { type: "footer", text: "bottom" },
        ]),
      ),
    ).toEqual([]);
  });

  it("is deterministic for the same IR", () => {
    const input = ir([
      { type: "heading", level: 1, text: "A" },
      { type: "paragraph", text: "a".repeat(1200) },
      { type: "table", table: { header_rows: 1, cells: [["x"], ["y"]] } },
    ]);
    expect(buildPassages(input)).toEqual(buildPassages(input));
  });

  it("splits oversized paragraphs into sentence-aligned chunks", () => {
    const sentence = "这是一个用于验证句子边界切分的完整句子。";
    const passages = buildPassages(
      ir([{ type: "paragraph", text: sentence.repeat(120) }]),
    );
    const chunks = passages[0]!.chunks;
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.content.endsWith("。")).toBe(true);
      expect(chunk.tokenCount).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
    }
    expect(passages[0]!.chunkerVersion).toBe("v3");
  });

  it("keeps the legacy v1 strategy available with its original formula behavior", () => {
    const input = ir([
      { type: "paragraph", text: "Intro" },
      { type: "formula", text: "E = mc^2" },
      { type: "paragraph", text: "After" },
    ]);
    const legacy = buildLegacyPassages(input);
    expect(legacy[0]!.chunkerVersion).toBe("v1");
    expect(legacy[0]!.chunks).toHaveLength(1);
    expect(legacy[0]!.chunks[0]!.content).toContain("E = mc^2");
  });
});
