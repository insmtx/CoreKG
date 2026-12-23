import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  ParserError,
  parseDocx,
  parseHtml,
  parsePptx,
  runParserHandler,
  validateIr,
} from "../src/index.js";

function zipOf(files: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, "utf8");
    const raw = Buffer.from(content, "utf8");
    const compressed = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    localParts.push(local, nameBytes, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

describe("docx parser", () => {
  it("extracts headings, paragraphs, lists and tables from document.xml", () => {
    const bytes = zipOf({
      "word/document.xml": `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title &amp; Intro</w:t></w:r></w:p>
            <w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:tab/><w:t>world</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>item one</w:t></w:r></w:p>
            <w:tbl>
              <w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Age</w:t></w:r></w:p></w:tc></w:tr>
              <w:tr><w:tc><w:p><w:r><w:t>Alice</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>30</w:t></w:r></w:p></w:tc></w:tr>
            </w:tbl>
          </w:body>
        </w:document>`,
    });
    const ir = validateIr(
      parseDocx({ bytes, documentVersionId: 7, fileName: "report.docx" }),
    );
    expect(ir.metadata).toMatchObject({ parser: "docx", parser_version: "1.1.0", title: "report.docx" });
    expect(ir.blocks.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "list",
      "table",
    ]);
    expect(ir.blocks[0]).toMatchObject({ text: "Title & Intro", level: 1 });
    expect(ir.blocks[1]!.text).toBe("Hello world");
    expect(ir.blocks[3]!.table).toEqual({
      header_rows: 1,
      cells: [
        ["Name", "Age"],
        ["Alice", "30"],
      ],
    });
  });

  it("resolves heading levels from styles.xml names and paragraph outlineLvl", () => {
    const bytes = zipOf({
      "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="1"><w:name w:val="Normal"/></w:style>
        <w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="3"><w:name w:val="heading 2"/></w:style>
      </w:styles>`,
      "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>Section</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="3"/></w:pPr><w:r><w:t>Subsection</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="1"/><w:outlineLvl w:val="2"/></w:pPr><w:r><w:t>Outline heading</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="1"/><w:outlineLvl w:val="9"/></w:pPr><w:r><w:t>Body</w:t></w:r></w:p>
      </w:body></w:document>`,
    });
    const ir = validateIr(
      parseDocx({ bytes, documentVersionId: 8, fileName: "styled.docx" }),
    );
    expect(ir.blocks.map((block) => [block.type, block.level ?? null, block.text])).toEqual([
      ["heading", 1, "Section"],
      ["heading", 2, "Subsection"],
      ["heading", 3, "Outline heading"],
      ["paragraph", null, "Body"],
    ]);
  });

  it("restores numbering labels, nested heading levels and TOC page numbers", () => {
    const bytes = zipOf({
      "docProps/app.xml": "<Properties><Pages>23</Pages></Properties>",
      "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style>
        <w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/></w:style>
      </w:styles>`,
      "word/numbering.xml": `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="10"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1"/></w:lvl></w:abstractNum>
        <w:abstractNum w:abstractNumId="11"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1)"/></w:lvl></w:abstractNum>
        <w:num w:numId="52"><w:abstractNumId w:val="10"/></w:num>
        <w:num w:numId="53"><w:abstractNumId w:val="11"/></w:num>
      </w:numbering>`,
      "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
        <w:p><w:r><w:t>Part 1 1</w:t></w:r></w:p>
        <w:p><w:r><w:t>一、HSE 17</w:t></w:r></w:p>
        <w:p><w:r><w:t>1 HSE 17</w:t></w:r></w:p>
        <w:p><w:r><w:t>2 Quality 18</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>Part 1</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="H2"/></w:pPr><w:r><w:t>一、HSE</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="H2"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="52"/></w:numPr></w:pPr><w:r><w:t>HSE</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="53"/></w:numPr></w:pPr><w:r><w:t>first item</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="53"/></w:numPr></w:pPr><w:r><w:t>second item</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="H2"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="52"/></w:numPr></w:pPr><w:r><w:t>Quality</w:t></w:r></w:p>
      </w:body></w:document>`,
    });
    const ir = validateIr(parseDocx({ bytes, documentVersionId: 9, fileName: "nested.docx" }));
    expect(ir.metadata.page_count).toBe(23);
    const content = ir.blocks.slice(4);
    expect(content.map((block) => [block.type, block.level ?? null, block.text, block.location.page])).toEqual([
      ["heading", 1, "Part 1", 1],
      ["heading", 2, "一、HSE", 17],
      ["heading", 3, "1 HSE", 17],
      ["list", null, "1) first item", 17],
      ["list", null, "2) second item", 17],
      ["heading", 3, "2 Quality", 18],
    ]);
  });

  it("rejects a corrupt or contentless docx", () => {
    expect(() =>
      parseDocx({ bytes: Buffer.from("not a zip"), documentVersionId: 1, fileName: "a.docx" }),
    ).toThrow(ParserError);
    const empty = zipOf({
      "word/document.xml": "<w:document><w:body><w:p/></w:body></w:document>",
    });
    expect(() =>
      parseDocx({ bytes: empty, documentVersionId: 1, fileName: "a.docx" }),
    ).toThrow(/empty_document/);
  });
});

describe("pptx parser", () => {
  it("follows presentation slide order and extracts titles, text and tables", () => {
    const bytes = zipOf({
      "ppt/presentation.xml": `<p:presentation xmlns:p="p" xmlns:r="r">
        <p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst>
      </p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships>
        <Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/>
        <Relationship Id="rId2" Type="slide" Target="slides/slide2.xml"/>
      </Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld xmlns:p="p" xmlns:a="a">
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>Second slide</a:t></a:r></a:p></p:txBody></p:sp>
      </p:sld>`,
      "ppt/slides/slide2.xml": `<p:sld xmlns:p="p" xmlns:a="a">
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>First slide</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:txBody><a:p><a:r><a:t>Body &lt;text&gt;</a:t></a:r></a:p></p:txBody></p:sp>
        <a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>A</a:t></a:r></a:p></a:txBody></a:tc>
          <a:tc><a:txBody><a:p><a:r><a:t>B</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>
      </p:sld>`,
    });
    const ir = validateIr(parsePptx({ bytes, documentVersionId: 9, fileName: "deck.pptx" }));
    expect(ir.metadata).toMatchObject({ parser: "pptx", page_count: 2 });
    expect(ir.blocks.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "table",
      "heading",
    ]);
    expect(ir.blocks[0]).toMatchObject({
      text: "First slide",
      location: { page: 1, bbox: [0, 0, 0, 0] },
    });
    expect(ir.blocks[1]!.text).toBe("Body <text>");
    expect(ir.blocks[2]!.table).toEqual({ header_rows: 0, cells: [["A", "B"]] });
    expect(ir.blocks[3]!.location!.page).toBe(2);
  });

  it("splits slides without title placeholders and keeps bullet markers", () => {
    const bytes = zipOf({
      "ppt/presentation.xml": `<p:presentation xmlns:p="p" xmlns:r="r">
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst>
      </p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships>
        <Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/>
        <Relationship Id="rId2" Type="slide" Target="slides/slide2.xml"/>
      </Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld xmlns:p="p" xmlns:a="a">
        <p:sp><p:txBody><a:p><a:r><a:t>Cover</a:t></a:r></a:p></p:txBody></p:sp>
      </p:sld>`,
      "ppt/slides/slide2.xml": `<p:sld xmlns:p="p" xmlns:a="a">
        <p:sp><p:txBody>
          <a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:t>First bullet</a:t></a:r></a:p>
          <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>Step</a:t></a:r></a:p>
        </p:txBody></p:sp>
      </p:sld>`,
    });
    const ir = validateIr(parsePptx({ bytes, documentVersionId: 10, fileName: "plain.pptx" }));
    expect(ir.metadata).toMatchObject({ parser_version: "1.1.0", page_count: 2 });
    expect(ir.blocks.map((block) => [block.type, block.level ?? null, block.text, block.location.page])).toEqual([
      ["heading", 1, "幻灯片 1", 1],
      ["paragraph", null, "Cover", 1],
      ["heading", 1, "幻灯片 2", 2],
      ["paragraph", null, "• First bullet", 2],
      ["paragraph", null, "1. Step", 2],
    ]);
  });

  it("rejects a zip without slides", () => {
    return expect(
      runParserHandler("pptx", {
        bytes: zipOf({ "readme.txt": "empty" }),
        documentVersionId: 1,
        fileName: "empty.pptx",
      }),
    ).rejects.toThrow(/invalid_pptx/);
  });
});

describe("html parser", () => {
  it("extracts title and semantic blocks while skipping scripts and styles", () => {
    const html = `<!doctype html><html><head><title>My &amp; Page</title>
      <style>.x { color: red; }</style><script>alert("no")</script></head>
      <body>
        <h1>Main heading</h1>
        <p>Hello <strong>bold</strong> &nbsp; <a href="#">link</a></p>
        <div>Loose text</div>
        <ul><li>First item</li><li>Second item</li></ul>
        <table><thead><tr><th>A</th><th>B</th></tr></thead>
          <tbody><tr><td>1</td><td>2</td></tr></tbody></table>
        <pre>line 1
line 2</pre>
      </body></html>`;
    const ir = validateIr(
      parseHtml({
        bytes: Buffer.from(html, "utf8"),
        documentVersionId: 11,
        fileName: "page.html",
      }),
    );
    expect(ir.metadata).toMatchObject({
      title: "My & Page",
      parser: "html",
      parser_version: "1.0.0",
    });
    expect(ir.blocks.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "list",
      "list",
      "table",
      "code",
    ]);
    expect(ir.blocks[0]).toMatchObject({ text: "Main heading", level: 1 });
    expect(ir.blocks[1]!.text).toBe("Hello bold link");
    expect(ir.blocks[2]!.text).toBe("Loose text");
    expect(ir.blocks[3]!.text).toBe("First item");
    expect(ir.blocks[5]!.table).toEqual({
      header_rows: 1,
      cells: [
        ["A", "B"],
        ["1", "2"],
      ],
    });
    expect(ir.blocks[6]!.text).toBe("line 1\nline 2");
    expect(ir.blocks.every((block) => !block.text.includes("alert"))).toBe(true);
  });

  it("rejects blank html instead of fabricating a document", () => {
    expect(() =>
      parseHtml({ bytes: Buffer.from("  \n"), documentVersionId: 1, fileName: "empty.html" }),
    ).toThrow(/empty_document/);
  });

  it("fails when no TypeScript handler exists for a pipeline parser", async () => {
    await expect(
      runParserHandler("mineru", {
        bytes: Buffer.from("x"),
        documentVersionId: 1,
        fileName: "a.pdf",
      }),
    ).rejects.toMatchObject({ reason: "parser_handler_unavailable:mineru" });
  });
});
