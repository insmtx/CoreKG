import { describe, expect, it } from "vitest";
import { documentIrSchema, type DocumentIr, type IrBlock } from "@corekg/contracts";
import {
  CHUNKER_VERSION,
  CHUNKER_VERSION_IDS,
  HEADING_CHUNKER_VERSION,
  MAX_CHUNK_TOKENS,
  WINDOW_CHUNKER_VERSION,
  WINDOW_CHUNK_TOKENS,
  WINDOW_OVERLAP_TOKENS,
} from "../src/domain/passage.js";
import {
  chunkPassages,
  chunkerStrategies,
  chunkerStrategyManifests,
  resolveChunkerStrategy,
} from "../src/application/chunker-strategy.js";
import {
  buildHeadingPassages,
  buildPassages,
  buildWindowPassages,
} from "../src/application/chunker.js";

type BlockInput = Partial<Omit<IrBlock, "id" | "order">> & { type: IrBlock["type"] };

function ir(blocks: BlockInput[]): DocumentIr {
  return documentIrSchema.parse({
    ir_version: "1.0",
    document_version_id: 1,
    metadata: {
      title: "Guide",
      language: "en",
      page_count: 1,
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

describe("chunker strategies", () => {
  it("registers one manifest per supported strategy version", () => {
    expect(chunkerStrategies.map((strategy) => strategy.id)).toEqual([...CHUNKER_VERSION_IDS]);
    expect(chunkerStrategyManifests.map((manifest) => manifest.key)).toEqual([
      "chunker.v1",
      "chunker.v2",
      "chunker.v3",
      "chunker.heading-v1",
      "chunker.window-v1",
    ]);
    for (const manifest of chunkerStrategyManifests) {
      expect(manifest.kinds).toEqual(["transform"]);
      expect(manifest.supports).toEqual(["text"]);
      expect(manifest.configSchema.safeParse({}).success).toBe(true);
      expect(manifest.configSchema.safeParse({ extra: true }).success).toBe(false);
    }
    expect(resolveChunkerStrategy(CHUNKER_VERSION)?.id).toBe("v3");
    expect(resolveChunkerStrategy("v1")?.build).toBeDefined();
    expect(
      resolveChunkerStrategy(HEADING_CHUNKER_VERSION)?.manifest.key,
    ).toBe("chunker.heading-v1");
    expect(resolveChunkerStrategy(WINDOW_CHUNKER_VERSION)?.id).toBe("window-v1");
    expect(resolveChunkerStrategy("unknown")).toBeUndefined();
  });

  it("uses v3 as the default and stamps the chunker version", () => {
    const input = ir([
      { type: "heading", level: 1, text: "A" },
      { type: "paragraph", text: "a" },
    ]);
    const defaults = chunkPassages(input);
    expect(defaults).toEqual(buildPassages(input));
    expect(defaults[0]!.chunkerVersion).toBe(CHUNKER_VERSION);
  });

  it("rejects unknown chunker versions", () => {
    expect(() => chunkPassages(ir([{ type: "paragraph", text: "x" }]), "v999")).toThrow(
      "chunker_version_invalid",
    );
  });

  it("heading-v1 groups nested subsections under their top-level heading", () => {
    const input = ir([
      { type: "heading", level: 1, text: "A" },
      { type: "paragraph", text: "a" },
      { type: "heading", level: 2, text: "B" },
      { type: "paragraph", text: "b" },
      { type: "heading", level: 2, text: "C" },
      { type: "paragraph", text: "c" },
      { type: "heading", level: 1, text: "D" },
      { type: "paragraph", text: "d" },
    ]);
    expect(buildPassages(input)).toHaveLength(4);
    const passages = buildHeadingPassages(input);
    expect(passages).toHaveLength(2);
    expect(passages.map((passage) => passage.headingPath)).toEqual([["A"], ["D"]]);
    expect(passages[0]!.chunkerVersion).toBe(HEADING_CHUNKER_VERSION);
    expect(passages[0]!.content).toBe("A\na\nB\nb\nC\nc");
    expect(passages[0]!.blockRefs).toEqual(["b2", "b3", "b4", "b5", "b6"]);
    expect(buildHeadingPassages(input)).toEqual(passages);
  });

  it("window-v1 splits into overlapping fixed-size token windows", () => {
    const text = "abcd".repeat(1000);
    const input = ir([{ type: "paragraph", text }]);
    const passages = buildWindowPassages(input);
    expect(passages).toHaveLength(1);
    expect(passages[0]!.chunkerVersion).toBe(WINDOW_CHUNKER_VERSION);
    const chunks = passages[0]!.chunks;
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.map((chunk) => chunk.sequence)).toEqual(chunks.map((_, index) => index));
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(WINDOW_CHUNK_TOKENS);
    }
    const overlapChars = WINDOW_OVERLAP_TOKENS * 2;
    expect(chunks[0]!.content.slice(-overlapChars)).toBe(chunks[1]!.content.slice(0, overlapChars));
    expect(chunks[0]!.tokenCount).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
    expect(buildWindowPassages(input)).toEqual(passages);
    expect(chunks[0]!.blockRefs).toEqual(["b1"]);
  });
});
