import { describe, expect, it } from "vitest";
import { validateIr } from "../src/application/ir-validator.js";
import { createPluginCatalog } from "@corekg/framework";
import { createParserResolver, parserPluginManifests, routeParser } from "../src/domain/parser-router.js";

const validIr = {
  ir_version: "1.0",
  document_version_id: 42,
  metadata: {
    title: "Report",
    language: "zh-CN",
    page_count: 2,
    parser: "mineru",
    parser_version: "2.1.0",
    partial: false,
  },
  blocks: [
    {
      id: "b1",
      order: 1,
      type: "heading",
      text: "Title",
      level: 1,
      location: { page: 1, bbox: [10, 20, 500, 60] },
    },
    {
      id: "b2",
      order: 2,
      type: "table",
      text: "",
      location: { page: 1, bbox: [10, 80, 500, 200] },
      table: { header_rows: 1, cells: [["a", "b"]] },
    },
    {
      id: "b3",
      order: 3,
      type: "figure",
      text: "",
      location: { page: 2, bbox: [10, 20, 300, 200] },
      figure: { storage_uri: "s3://bucket/img-1.png", caption: "chart" },
    },
  ],
};

const broken = (mutate: (ir: typeof validIr) => void): unknown => {
  const copy = structuredClone(validIr);
  mutate(copy);
  return copy;
};

describe("document IR", () => {
  it("accepts a well-formed IR", () => {
    expect(validateIr(validIr).blocks).toHaveLength(3);
  });

  it("rejects a wrong version, order, id, bbox or block type", () => {
    expect(() => validateIr(broken((ir) => (ir.ir_version = "2.0")))).toThrow(/invalid_ir/);
    expect(() => validateIr(broken((ir) => (ir.blocks[1]!.order = 5)))).toThrow(/invalid_ir/);
    expect(() => validateIr(broken((ir) => (ir.blocks[1]!.id = "b9")))).toThrow(/invalid_ir/);
    expect(() =>
      validateIr(broken((ir) => (ir.blocks[0]!.location.bbox = [500, 20, 10, 60]))),
    ).toThrow(/invalid_ir/);
    expect(() => validateIr(broken((ir) => (ir.blocks[0]!.type = "widget")))).toThrow(
      /invalid_ir/,
    );
  });

  it("keeps table and figure payloads on their own block type", () => {
    expect(() =>
      validateIr(broken((ir) => (ir.blocks[0]!.table = { header_rows: 0, cells: [["x"]] }))),
    ).toThrow(/invalid_ir/);
    expect(() =>
      validateIr(broken((ir) => (ir.blocks[2]!.figure = undefined as never))),
    ).toThrow(/invalid_ir/);
    expect(() =>
      validateIr(
        broken((ir) => {
          delete (ir.blocks[1] as { table?: unknown }).table;
        }),
      ),
    ).toThrow(/invalid_ir/);
  });

  it("rejects an empty documents", () => {
    expect(() => validateIr(broken((ir) => (ir.blocks = [])))).toThrow(/invalid_ir/);
  });
});

describe("parser router", () => {
  it("routes PDF by mime or extension", () => {
    expect(routeParser({ mimeType: "application/pdf", fileName: "a.bin" })).toBe("mineru");
    expect(routeParser({ mimeType: "application/octet-stream", fileName: "a.PDF" })).toBe(
      "mineru",
    );
  });

  it("routes text and markdown by mime or extension", () => {
    expect(routeParser({ mimeType: "text/plain", fileName: "a" })).toBe("plaintext");
    expect(routeParser({ mimeType: "text/markdown; charset=utf-8", fileName: "a" })).toBe(
      "plaintext",
    );
    expect(routeParser({ mimeType: "application/octet-stream", fileName: "a.md" })).toBe(
      "plaintext",
    );
    expect(routeParser({ mimeType: "", fileName: "a.txt" })).toBe("plaintext");
    expect(
      routeParser({
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        fileName: "a.bin",
      }),
    ).toBe("excel");
    expect(routeParser({ mimeType: "text/csv", fileName: "a.bin" })).toBe("excel");
    expect(routeParser({ mimeType: "application/octet-stream", fileName: "a.xlsx" })).toBe(
      "excel",
    );
    expect(routeParser({ mimeType: "", fileName: "a.CSV" })).toBe("excel");
  });

  it("routes docx, pptx and html by mime or extension", () => {
    expect(
      routeParser({
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        fileName: "a.bin",
      }),
    ).toBe("docx");
    expect(routeParser({ mimeType: "application/octet-stream", fileName: "a.DOCX" })).toBe(
      "docx",
    );
    expect(
      routeParser({
        mimeType:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        fileName: "a.bin",
      }),
    ).toBe("pptx");
    expect(routeParser({ mimeType: "", fileName: "slides.pptx" })).toBe("pptx");
    expect(routeParser({ mimeType: "text/html; charset=utf-8", fileName: "page.bin" })).toBe(
      "html",
    );
    expect(routeParser({ mimeType: "application/xhtml+xml", fileName: "page" })).toBe("html");
    expect(routeParser({ mimeType: "application/octet-stream", fileName: "page.htm" })).toBe(
      "html",
    );
  });

  it("resolves only parser plugins present in the supplied catalog", () => {
    const docx = parserPluginManifests.find((manifest) => manifest.key === "parser.docx")!;
    const resolver = createParserResolver(createPluginCatalog([docx]));
    expect(resolver.resolve({ mimeType: "", fileName: "a.docx" })).toMatchObject({
      name: "docx",
      execution: "document",
    });
    expect(resolver.resolve({ mimeType: "application/pdf", fileName: "a.pdf" })).toEqual({
      unsupported: "application/pdf",
    });
  });

  it("reports unsupported types instead of degrading", () => {
    expect(routeParser({ mimeType: "application/msword", fileName: "a.doc" })).toBe("doc");
    expect(routeParser({ mimeType: "application/vnd.ms-powerpoint", fileName: "a.ppt" })).toBe(
      "ppt",
    );
    expect(routeParser({ mimeType: "", fileName: "legacy.xls" })).toBe("xls");
    expect(routeParser({ mimeType: "image/heic", fileName: "a.heic" })).toEqual({
      unsupported: "image/heic",
    });
    expect(routeParser({ mimeType: "image/png", fileName: "a.png" })).toBe("image");
    expect(routeParser({ mimeType: "video/mp4", fileName: "clip.bin" })).toBe("video");
    expect(routeParser({ mimeType: "", fileName: "voice.m4a" })).toBe("audio");
    expect(routeParser({ mimeType: "", fileName: "a.ofd" })).toEqual({ unsupported: "ofd" });
  });
});
