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
const RUN_TOKEN = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)\b[^>]*\/>/g;
const STYLE_TOKEN = /<w:pStyle\b[^>]*w:val="([^"]+)"/i;
const NUM_ID_TOKEN = /<w:numId\b[^>]*w:val="(\d+)"/i;
const ILVL_TOKEN = /<w:ilvl\b[^>]*w:val="(\d+)"/i;
const PAGE_BREAK_TOKEN = /<w:lastRenderedPageBreak\b[^>]*\/?>|<w:br\b[^>]*\bw:type="page"[^>]*\/?>/g;

interface StyleDefinition {
  headingLevel?: number | undefined;
  numId?: string | undefined;
  ilvl?: number | undefined;
}

interface NumberingLevel {
  start: number;
  numFmt: string;
  lvlText: string;
}

interface NumberingDefinitions {
  numToAbstract: Map<string, string>;
  levelsByAbstract: Map<string, Map<number, NumberingLevel>>;
  overrides: Map<string, Map<number, number>>;
}

interface PendingBlock {
  block: IrBlockInput;
  layoutPage: number;
}

class NumberingTracker {
  private readonly counters = new Map<string, Array<number | undefined>>();

  constructor(private readonly definitions: NumberingDefinitions) {}

  labelFor(numId: string, ilvl: number): string {
    const abstractId = this.definitions.numToAbstract.get(numId);
    if (abstractId === undefined) {
      return "";
    }
    const levels = this.definitions.levelsByAbstract.get(abstractId);
    const level = levels?.get(ilvl);
    if (levels === undefined || level === undefined) {
      return "";
    }
    let counters = this.counters.get(numId);
    if (counters === undefined) {
      counters = [];
      this.counters.set(numId, counters);
    }
    const start = this.definitions.overrides.get(numId)?.get(ilvl) ?? level.start;
    counters[ilvl] = counters[ilvl] === undefined ? start : counters[ilvl]! + 1;
    for (let deeper = ilvl + 1; deeper < counters.length; deeper += 1) {
      counters[deeper] = undefined;
    }
    if (level.numFmt === "bullet") {
      return level.lvlText === "" ? "•" : level.lvlText.replace(/%\d+/g, "");
    }
    if (level.numFmt === "none") {
      return "";
    }
    const valueAt = (index: number): number =>
      counters[index] ?? levels.get(index)?.start ?? 1;
    return level.lvlText
      .replace(/%(\d+)/g, (_match, digits: string) => {
        const index = Number(digits) - 1;
        const referenced = levels.get(index);
        return formatNumber(valueAt(index), referenced?.numFmt ?? "decimal");
      })
      .trim();
  }
}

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
  const styleDefinitions = parseStyles(zip);
  const numbering = new NumberingTracker(parseNumbering(zip));
  const headingStack: Array<{ level: number; auto: boolean }> = [];
  const pending: PendingBlock[] = [];

  let layoutPage = 1;
  let cursor = 0;
  for (const match of documentXml.matchAll(BODY_TOKEN)) {
    const token = match[0];
    const start = match.index ?? 0;
    layoutPage += countPageBreaks(documentXml.slice(cursor, start));
    const startPage = layoutPage + pageBreakPrefixCount(token);
    cursor = start + token.length;

    if (token.startsWith("<w:tbl")) {
      const table = parseTable(
        token,
        (xml) => numberedParagraph(xml, styleDefinitions, numbering),
      );
      if (table !== undefined) {
        pending.push({ block: table, layoutPage: startPage });
      }
      layoutPage += countPageBreaks(token);
      continue;
    }

    const rawText = paragraphText(token);
    if (rawText === "") {
      layoutPage += countPageBreaks(token);
      continue;
    }
    const styleId = STYLE_TOKEN.exec(token)?.[1];
    const style = styleId === undefined ? undefined : styleDefinitions.get(styleId);
    const directNumPr = /<w:numPr\b/.test(token);
    const numInfo = numberingInfo(token, style);
    const label = numbering.labelFor(numInfo.numId ?? "", numInfo.ilvl);
    const text = label === "" || rawText.startsWith(label) ? rawText : `${label} ${rawText}`;
    const headingBase =
      outlineLevelOf(token) ?? style?.headingLevel ?? headingLevelOf(styleId);
    const hasNumbering = directNumPr || numInfo.numId !== undefined;
    if (headingBase !== undefined) {
      let level = headingBase;
      const autoNumbered = label !== "";
      if (
        autoNumbered &&
        headingStack.some((entry) => entry.level === headingBase && !entry.auto)
      ) {
        // Manual same-style headings such as "一、HSE要求及质量保证" act as
        // parents for automatically numbered subheadings such as "1 HSE要求".
        level = headingBase + 1;
      }
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, auto: autoNumbered });
      pending.push({
        block: { type: "heading", text, level, location: location(startPage) },
        layoutPage: startPage,
      });
    } else if (hasNumbering) {
      pending.push({
        block: { type: "list", text, location: location(startPage) },
        layoutPage: startPage,
      });
    } else {
      pending.push({
        block: { type: "paragraph", text, location: location(startPage) },
        layoutPage: startPage,
      });
    }
    layoutPage += countPageBreaks(token);
  }

  const tocPages = extractTocPages(pending);
  let tocActive = false;
  let currentTocPage = 1;
  for (const item of pending) {
    const block = item.block;
    if (block.type === "heading") {
      const tocPage = tocPages.get(normalizeKey(block.text ?? ""));
      if (tocPage !== undefined) {
        currentTocPage = tocPage;
        tocActive = true;
      }
    }
    const page = tocActive ? currentTocPage : item.layoutPage;
    block.location = location(page);
  }

  const pagesMetadata = parsePageCount(zip);
  const observedMaxPage = Math.max(
    1,
    ...pending.map((item) => item.block.location?.page ?? 1),
  );
  const pageCount = Math.max(pagesMetadata ?? 1, observedMaxPage);
  return buildDocumentIr({
    documentVersionId: input.documentVersionId,
    title: input.fileName,
    parser: "docx",
    parserVersion: "1.1.0",
    pageCount,
    blocks: pending.map((item) => item.block),
  });
}

function parseTable(
  tableXml: string,
  formatParagraph: (xml: string) => string = paragraphText,
): IrBlockInput | undefined {
  const rows: string[][] = [];
  let firstRowHasHeader = false;
  for (const rowMatch of tableXml.matchAll(ROW_TOKEN)) {
    const rowXml = rowMatch[0];
    const cells: string[] = [];
    for (const cellMatch of rowXml.matchAll(CELL_TOKEN)) {
      const paragraphs: string[] = [];
      for (const paragraphMatch of cellMatch[0].matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
        const text = formatParagraph(paragraphMatch[0]);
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
    table: { header_rows: firstRowHasHeader ? 1 : 0, cells: rows },
  };
}

function numberedParagraph(
  xml: string,
  styles: Map<string, StyleDefinition>,
  numbering: NumberingTracker,
): string {
  const text = paragraphText(xml);
  if (text === "") {
    return "";
  }
  const styleId = STYLE_TOKEN.exec(xml)?.[1];
  const style = styleId === undefined ? undefined : styles.get(styleId);
  const info = numberingInfo(xml, style);
  const label = numbering.labelFor(info.numId ?? "", info.ilvl);
  return label === "" || text.startsWith(label) ? text : `${label} ${text}`;
}

function numberingInfo(
  xml: string,
  style: StyleDefinition | undefined,
): { numId?: string; ilvl: number } {
  const numPr = /<w:numPr\b[\s\S]*?<\/w:numPr>/i.exec(xml)?.[0];
  const numId = NUM_ID_TOKEN.exec(numPr ?? "")?.[1] ?? style?.numId;
  const ilvlRaw = ILVL_TOKEN.exec(numPr ?? "")?.[1];
  const ilvl = ilvlRaw === undefined ? style?.ilvl ?? 0 : Number(ilvlRaw);
  return numId === undefined ? { ilvl } : { numId, ilvl };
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

function parseStyles(zip: ZipReader): Map<string, StyleDefinition> {
  const stylesXml = zip.read("word/styles.xml")?.toString("utf8");
  const styles = new Map<string, StyleDefinition>();
  if (stylesXml === undefined) {
    return styles;
  }
  for (const match of stylesXml.matchAll(/<w:style\b[\s\S]*?<\/w:style>/gi)) {
    const block = match[0];
    const id = /\bw:styleId="([^"]+)"/i.exec(block)?.[1];
    if (id === undefined) {
      continue;
    }
    const name = /<w:name\b[^>]*\bw:val="([^"]+)"/i.exec(block)?.[1];
    const numPr = /<w:numPr\b[\s\S]*?<\/w:numPr>/i.exec(block)?.[0];
    const numId = NUM_ID_TOKEN.exec(numPr ?? "")?.[1];
    const ilvlRaw = ILVL_TOKEN.exec(numPr ?? "")?.[1];
    styles.set(id, {
      headingLevel: headingLevelOf(name) ?? outlineLevelOf(block),
      ...(numId === undefined ? {} : { numId }),
      ...(ilvlRaw === undefined ? {} : { ilvl: Number(ilvlRaw) }),
    });
  }
  return styles;
}

function parseNumbering(zip: ZipReader): NumberingDefinitions {
  const xml = zip.read("word/numbering.xml")?.toString("utf8") ?? "";
  const numToAbstract = new Map<string, string>();
  const levelsByAbstract = new Map<string, Map<number, NumberingLevel>>();
  const overrides = new Map<string, Map<number, number>>();
  if (xml === "") {
    return { numToAbstract, levelsByAbstract, overrides };
  }
  for (const match of xml.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>[\s\S]*?<\/w:abstractNum>/g)) {
    const levels = new Map<number, NumberingLevel>();
    for (const levelMatch of match[0].matchAll(/<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      const ilvl = Number(levelMatch[1]);
      const body = levelMatch[2] ?? "";
      const startRaw = /<w:start\b[^>]*w:val="(-?\d+)"/.exec(body)?.[1];
      const numFmt = /<w:numFmt\b[^>]*w:val="([^"]+)"/.exec(body)?.[1] ?? "decimal";
      const lvlTextRaw = /<w:lvlText\b[^>]*w:val="([^"]*)"/.exec(body)?.[1];
      levels.set(ilvl, {
        start: startRaw === undefined ? 1 : Number(startRaw),
        numFmt,
        lvlText: lvlTextRaw === undefined ? `%${ilvl + 1}` : decodeEntities(lvlTextRaw),
      });
    }
    levelsByAbstract.set(match[1]!, levels);
  }
  for (const match of xml.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const numId = match[1]!;
    const body = match[2] ?? "";
    const abstractId = /<w:abstractNumId\b[^>]*w:val="(\d+)"/.exec(body)?.[1];
    if (abstractId === undefined) {
      continue;
    }
    numToAbstract.set(numId, abstractId);
    for (const overrideMatch of body.matchAll(/<w:lvlOverride\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvlOverride>/g)) {
      const startOverride = /<w:startOverride\b[^>]*w:val="(-?\d+)"/.exec(overrideMatch[2] ?? "")?.[1];
      if (startOverride === undefined) {
        continue;
      }
      const map = overrides.get(numId) ?? new Map<number, number>();
      map.set(Number(overrideMatch[1]), Number(startOverride));
      overrides.set(numId, map);
    }
  }
  return { numToAbstract, levelsByAbstract, overrides };
}

function extractTocPages(blocks: readonly PendingBlock[]): Map<string, number> {
  const firstHeading = blocks.findIndex((item) => item.block.type === "heading");
  const region = firstHeading === -1 ? blocks : blocks.slice(0, firstHeading);
  const pages = new Map<string, number>();
  let count = 0;
  for (const item of region) {
    const block = item.block;
    if (block.type === "table" || block.type === "heading") {
      continue;
    }
    for (const rawLine of (block.text ?? "").split(/\r?\n/)) {
      const line = normalizeText(rawLine).trim();
      if (line === "") {
        continue;
      }
      const match = /^(.+?)\s*(\d{1,4})$/u.exec(line);
      if (match === null) {
        continue;
      }
      const title = match[1]!.replace(/[\s.·…]+$/u, "").trim();
      const page = Number(match[2]);
      if (title.length < 2 || !/\p{L}/u.test(title) || page <= 0) {
        continue;
      }
      pages.set(normalizeKey(title), page);
      count += 1;
    }
  }
  return count >= 3 ? pages : new Map();
}

function normalizeKey(value: string): string {
  return value.replace(/\s+/g, "").replace(/[.·…]/g, "").toLowerCase();
}

function parsePageCount(zip: ZipReader): number | undefined {
  const appXml = zip.read("docProps/app.xml")?.toString("utf8");
  const match = appXml === undefined ? null : /<Pages>(\d+)<\/Pages>/u.exec(appXml);
  if (match === null) {
    return undefined;
  }
  const pages = Number(match[1]);
  return Number.isFinite(pages) && pages > 0 ? pages : undefined;
}

function countPageBreaks(xml: string): number {
  return xml.match(PAGE_BREAK_TOKEN)?.length ?? 0;
}

function pageBreakPrefixCount(token: string): number {
  const firstText = token.search(/<w:t(?:\s[^>]*)?>/);
  const prefix = firstText < 0 ? token : token.slice(0, firstText);
  const pageBreakBefore = /<w:pageBreakBefore\b/.test(prefix) ? 1 : 0;
  return countPageBreaks(prefix) + pageBreakBefore;
}

function formatNumber(value: number, format: string): string {
  switch (format) {
    case "decimalZero":
      return String(value).padStart(2, "0");
    case "lowerLetter":
      return lettersOf(value).toLowerCase();
    case "upperLetter":
      return lettersOf(value).toUpperCase();
    case "lowerRoman":
      return romanOf(value).toLowerCase();
    case "upperRoman":
      return romanOf(value).toUpperCase();
    case "chineseCounting":
    case "chineseCountingThousand":
    case "ideographDigital":
    case "chineseLegalSimplified":
      return chineseNumberOf(value);
    default:
      return String(value);
  }
}

function lettersOf(value: number): string {
  if (value <= 0) {
    return String(value);
  }
  let remaining = value;
  let result = "";
  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCharCode(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }
  return result;
}

function romanOf(value: number): string {
  if (value <= 0 || value >= 4000) {
    return String(value);
  }
  const numerals: Array<[number, string]> = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let remaining = value;
  let result = "";
  for (const [amount, numeral] of numerals) {
    while (remaining >= amount) {
      result += numeral;
      remaining -= amount;
    }
  }
  return result;
}

function chineseNumberOf(value: number): string {
  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (value <= 0 || value >= 100) {
    return String(value);
  }
  if (value < 10) {
    return digits[value]!;
  }
  const tens = Math.floor(value / 10);
  const ones = value % 10;
  const prefix = tens === 1 ? "十" : `${digits[tens]}十`;
  return ones === 0 ? prefix : `${prefix}${digits[ones]}`;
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

function location(page: number): IrLocation {
  return { page, bbox: [0, 0, 0, 0] };
}
