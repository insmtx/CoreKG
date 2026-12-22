import {
  ParserError,
  buildDocumentIr,
  type DocumentIr,
  type IrBlockInput,
  type IrLocation,
} from "../domain/document-ir.js";
import { decodeEntities, normalizeText } from "./xml-text.js";
import { ZipReader } from "./zip-reader.js";

const BODY_TOKEN = /<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
const ROW_TOKEN = /<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g;
const CELL_TOKEN = /<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g;
const RUN_TOKEN = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)\s*\/>/g;
const STYLE_TOKEN = /<w:pStyle\b[^>]*w:val="([^"]+)"/i;

export function parseDocx(input: {
  bytes: Buffer;
  documentVersionId: number;
  fileName: string;
}): DocumentIr {
  const zip = new ZipReader(input.bytes);
  const documentXml = zip.read("word/document.xml")?.toString("utf8");
  if (documentXml === undefined || documentXml.trim() === "") {
    throw new ParserError("invalid_docx");
  }
  const styleHeadings = parseStyleHeadings(zip);

  const blocks: IrBlockInput[] = [];
  for (const match of documentXml.matchAll(BODY_TOKEN)) {
    const token = match[0];
    if (token.startsWith("<w:tbl")) {
      const table = parseTable(token);
      if (table !== undefined) {
        blocks.push(table);
      }
      continue;
    }
    const text = paragraphText(token);
    if (text === "") {
      continue;
    }
    const style = STYLE_TOKEN.exec(token)?.[1];
    const headingLevel =
      outlineLevelOf(token) ??
      (style === undefined ? undefined : styleHeadings.get(style)) ??
      headingLevelOf(style);
    if (headingLevel !== undefined) {
      blocks.push({ type: "heading", text, level: headingLevel, location: location() });
    } else if (/<w:numPr\b/.test(token)) {
      blocks.push({ type: "list", text, location: location() });
    } else {
      blocks.push({ type: "paragraph", text, location: location() });
    }
  }

  return buildDocumentIr({
    documentVersionId: input.documentVersionId,
    title: input.fileName,
    parser: "docx",
    parserVersion: "1.0.0",
    blocks,
  });
}

function parseTable(tableXml: string): IrBlockInput | undefined {
  const rows: string[][] = [];
  let firstRowHasHeader = false;
  for (const rowMatch of tableXml.matchAll(ROW_TOKEN)) {
    const rowXml = rowMatch[0];
    const cells: string[] = [];
    for (const cellMatch of rowXml.matchAll(CELL_TOKEN)) {
      const paragraphs: string[] = [];
      for (const paragraphMatch of cellMatch[0].matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
        const text = paragraphText(paragraphMatch[0]);
        if (text !== "") {
          paragraphs.push(text);
        }
      }
      cells.push(paragraphs.join("\n"));
    }
    if (cells.length > 0) {
      if (rows.length === 0) {
        firstRowHasHeader = /<w:tblHeader\b/.test(rowXml);
      }
      rows.push(cells);
    }
  }
  if (rows.length === 0) {
    return undefined;
  }
  return {
    type: "table",
    text: "",
    location: location(),
    table: { header_rows: firstRowHasHeader ? 1 : 0, cells: rows },
  };
}

function paragraphText(xml: string): string {
  let pending = "";
  for (const match of xml.matchAll(RUN_TOKEN)) {
    if (match[1] !== undefined) {
      pending += decodeEntities(match[1].replace(/<[^>]+>/g, " "));
      continue;
    }
    if (match[0].includes("w:tab")) {
      pending += "\t";
    } else {
      pending += "\n";
    }
  }
  return normalizeParagraph(pending);
}

function normalizeParagraph(text: string): string {
  return text
    .split("\n")
    .map((line) => normalizeText(line))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function parseStyleHeadings(zip: ZipReader): Map<string, number> {
  const stylesXml = zip.read("word/styles.xml")?.toString("utf8");
  const headings = new Map<string, number>();
  if (stylesXml === undefined) {
    return headings;
  }
  for (const match of stylesXml.matchAll(/<w:style\b[\s\S]*?<\/w:style>/gi)) {
    const block = match[0];
    const id = /\bw:styleId="([^"]+)"/i.exec(block)?.[1];
    if (id === undefined) {
      continue;
    }
    const name = /<w:name\b[^>]*\bw:val="([^"]+)"/i.exec(block)?.[1];
    const level = headingLevelOf(name) ?? outlineLevelOf(block);
    if (level !== undefined) {
      headings.set(id, level);
    }
  }
  return headings;
}

function headingLevelOf(style: string | undefined): number | undefined {
  if (style === undefined) {
    return undefined;
  }
  const normalized = style.trim().toLowerCase();
  if (normalized === "title") {
    return 1;
  }
  const match = /^heading\s*([1-9])$/i.exec(normalized);
  return match === null ? undefined : Number(match[1]);
}

/** Word stores heading outline levels 0-based (0 = Heading 1, 9 = body text). */
function outlineLevelOf(xml: string): number | undefined {
  const match = /<w:outlineLvl\b[^>]*\bw:val="(\d+)"[^>]*>/i.exec(xml);
  if (match === null) {
    return undefined;
  }
  const value = Number(match[1]);
  return value >= 0 && value <= 8 ? value + 1 : undefined;
}

function location(): IrLocation {
  return { page: 1, bbox: [0, 0, 0, 0] };
}
