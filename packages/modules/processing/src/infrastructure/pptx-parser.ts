import {
  ParserError,
  buildDocumentIr,
  type DocumentIr,
  type IrBlockInput,
  type IrLocation,
} from "../domain/document-ir.js";
import { decodeEntities, normalizeText } from "./xml-text.js";
import { ZipReader } from "./zip-reader.js";

const SLIDE_TOKEN = /<p:sp(?:\s[^>]*)?>[\s\S]*?<\/p:sp>|<a:tbl(?:\s[^>]*)?>[\s\S]*?<\/a:tbl>/g;
const PARAGRAPH_TOKEN = /<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g;
const RUN_TOKEN = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\s*\/>/g;
const ROW_TOKEN = /<a:tr(?:\s[^>]*)?>[\s\S]*?<\/a:tr>/g;
const CELL_TOKEN = /<a:tc(?:\s[^>]*)?>[\s\S]*?<\/a:tc>/g;
const RELATIONSHIP_TOKEN = /<Relationship\b[^>]*>/g;

export function parsePptx(input: {
  bytes: Buffer;
  documentVersionId: number;
  fileName: string;
}): DocumentIr {
  const zip = new ZipReader(input.bytes);
  const slidePaths = orderedSlides(zip);
  if (slidePaths.length === 0) {
    throw new ParserError("invalid_pptx");
  }

  const blocks: IrBlockInput[] = [];
  slidePaths.forEach((path, index) => {
    const slideXml = zip.read(path)?.toString("utf8");
    if (slideXml === undefined) {
      throw new ParserError("invalid_pptx");
    }
    const page = index + 1;
    const slideBlocks: IrBlockInput[] = [];
    let autoNumber = 0;
    const autoNumberStart = 1;
    for (const match of slideXml.matchAll(SLIDE_TOKEN)) {
      const token = match[0];
      if (token.startsWith("<a:tbl")) {
        const table = parseTable(token, page);
        if (table !== undefined) {
          slideBlocks.push(table);
        }
        continue;
      }
      const isTitle = /<p:ph\b[^>]*type="(?:title|ctrTitle)"/i.test(token);
      for (const paragraphMatch of token.matchAll(PARAGRAPH_TOKEN)) {
        let text = paragraphText(paragraphMatch[0]);
        if (text === "") {
          continue;
        }
        if (!isTitle) {
          const bullet = bulletOf(paragraphMatch[0]);
          if (bullet !== "" && bullet !== "numbered") {
            text = `${bullet} ${text}`;
          } else if (bullet === "numbered") {
            if (autoNumber === 0) {
              autoNumber = autoNumberStart;
            } else {
              autoNumber += 1;
            }
            text = `${autoNumber}. ${text}`;
          }
        }
        slideBlocks.push(
          isTitle
            ? { type: "heading", text, level: 1, location: location(page) }
            : { type: "paragraph", text, location: location(page) },
        );
      }
    }
    if (slideBlocks.length > 0 && !slideBlocks.some((block) => block.type === "heading")) {
      // Decks stored as text boxes often have no title placeholder. Give each
      // slide a section marker so passages/pages never merge across slides.
      slideBlocks.unshift({
        type: "heading",
        text: `幻灯片 ${page}`,
        level: 1,
        location: location(page),
      });
    }
    blocks.push(...slideBlocks);
  });

  return buildDocumentIr({
    documentVersionId: input.documentVersionId,
    title: input.fileName,
    parser: "pptx",
    parserVersion: "1.1.0",
    pageCount: slidePaths.length,
    blocks,
  });
}

function orderedSlides(zip: ZipReader): string[] {
  const presentation = zip.read("ppt/presentation.xml")?.toString("utf8");
  const rels = zip.read("ppt/_rels/presentation.xml.rels")?.toString("utf8");
  const ordered: string[] = [];
  if (presentation !== undefined && rels !== undefined) {
    const targets = new Map<string, string>();
    for (const relMatch of rels.matchAll(RELATIONSHIP_TOKEN)) {
      const tag = relMatch[0];
      const id = attributeOf(tag, "Id");
      const target = attributeOf(tag, "Target");
      if (id !== undefined && target !== undefined) {
        targets.set(id, normalizeSlidePath(target));
      }
    }
    for (const slideMatch of presentation.matchAll(/<p:sldId\b[^>]*\/?>/g)) {
      const id = attributeOf(slideMatch[0], "r:id");
      const target = id === undefined ? undefined : targets.get(id);
      if (target !== undefined && zip.has(target) && !ordered.includes(target)) {
        ordered.push(target);
      }
    }
  }
  if (ordered.length > 0) {
    return ordered;
  }
  return zip
    .names()
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => slideNumber(a) - slideNumber(b));
}


function bulletOf(paragraphXml: string): string {
  const pPr = /<a:pPr\b[\s\S]*?<\/a:pPr>/i.exec(paragraphXml)?.[0] ?? "";
  if (/<a:buNone\b/i.test(pPr)) {
    return "";
  }
  if (/<a:buAutoNum\b/i.test(pPr)) {
    return "numbered";
  }
  const charMatch = /<a:buChar\b[^>]*\bchar="([^"]*)"/i.exec(pPr);
  if (charMatch !== null) {
    return decodeEntities(charMatch[1] ?? "") || "•";
  }
  return "";
}

function normalizeSlidePath(target: string): string {
  if (target.startsWith("/")) {
    return target.slice(1);
  }
  if (target.startsWith("ppt/")) {
    return target;
  }
  return `ppt/${target.replace(/^\.\//, "")}`;
}

function slideNumber(path: string): number {
  const match = /slide(\d+)\.xml$/.exec(path);
  return match === null ? Number.MAX_SAFE_INTEGER : Number(match[1]);
}

function parseTable(tableXml: string, page: number): IrBlockInput | undefined {
  const rows: string[][] = [];
  for (const rowMatch of tableXml.matchAll(ROW_TOKEN)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[0].matchAll(CELL_TOKEN)) {
      const paragraphs: string[] = [];
      for (const paragraphMatch of cellMatch[0].matchAll(PARAGRAPH_TOKEN)) {
        const text = paragraphText(paragraphMatch[0]);
        if (text !== "") {
          paragraphs.push(text);
        }
      }
      cells.push(paragraphs.join("\n"));
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) {
    return undefined;
  }
  return {
    type: "table",
    text: "",
    location: location(page),
    table: { header_rows: 0, cells: rows },
  };
}

function paragraphText(xml: string): string {
  let text = "";
  let hasBreak = false;
  for (const match of xml.matchAll(RUN_TOKEN)) {
    if (match[1] !== undefined) {
      text += decodeEntities(match[1].replace(/<[^>]+>/g, " "));
    } else {
      text += "\n";
      hasBreak = true;
    }
  }
  const normalized = text
    .split("\n")
    .map((line) => normalizeText(line))
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return hasBreak ? normalized : normalizeText(normalized.replaceAll("\n", " "));
}

function attributeOf(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`\\b${escaped}="([^"]*)"`, "i").exec(tag);
  return match?.[1];
}

function location(page: number): IrLocation {
  return { page, bbox: [0, 0, 0, 0] };
}
