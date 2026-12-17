import {
  ParserError,
  buildDocumentIr,
  type DocumentIr,
  type IrBlockInput,
  type IrLocation,
} from "../domain/document-ir.js";
import { decodeEntities, normalizeText } from "./xml-text.js";

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<\/\s*([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+/g;
const TITLE = /<title\b[^>]*>([\s\S]*?)<\/title>/i;
const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "svg", "head"]);
const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);
const BLOCK_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "form",
  "header",
  "hr",
  "main",
  "nav",
  "ol",
  "section",
  "ul",
]);

interface TableState {
  rows: string[][];
  headerRows: number;
  row?: string[] | undefined;
  rowHeaderFlags: boolean[];
  cell?: string[] | undefined;
  inThead: boolean;
}

export function parseHtml(input: {
  bytes: Buffer;
  documentVersionId: number;
  fileName: string;
}): DocumentIr {
  const html = input.bytes.toString("utf8").replace(/^\uFEFF/, "");
  if (html.trim() === "") {
    throw new ParserError("empty_document");
  }
  const titleMatch = TITLE.exec(html);
  const title =
    titleMatch === null
      ? input.fileName
      : normalizeText(decodeEntities(titleMatch[1]!.replace(/<[^>]+>/g, " "))) ||
        input.fileName;

  const blocks: IrBlockInput[] = [];
  const skipStack: string[] = [];
  let heading: { level: number; parts: string[] } | undefined;
  let preParts: string[] | undefined;
  let listParts: string[] | undefined;
  let table: TableState | undefined;
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    const text = normalizeText(decodeEntities(paragraph.join("")));
    paragraph = [];
    if (text !== "") {
      blocks.push({ type: "paragraph", text, location: location() });
    }
  };
  const flushHeading = (): void => {
    if (heading === undefined) {
      return;
    }
    const text = normalizeText(decodeEntities(heading.parts.join("")));
    const level = heading.level;
    heading = undefined;
    if (text !== "") {
      blocks.push({ type: "heading", text, level, location: location() });
    }
  };
  const flushList = (): void => {
    if (listParts === undefined) {
      return;
    }
    const text = normalizeText(decodeEntities(listParts.join("")));
    listParts = undefined;
    if (text !== "") {
      blocks.push({ type: "list", text, location: location() });
    }
  };
  const flushPre = (): void => {
    if (preParts === undefined) {
      return;
    }
    const text = decodeEntities(preParts.join("")).replace(/^\n+|\n+$/g, "");
    preParts = undefined;
    if (text.trim() !== "") {
      blocks.push({ type: "code", text, location: location() });
    }
  };
  const flushTable = (): void => {
    if (table === undefined) {
      return;
    }
    const current = table;
    table = undefined;
    if (current.rows.length > 0) {
      blocks.push({
        type: "table",
        text: "",
        location: location(),
        table: {
          header_rows: Math.min(current.headerRows, current.rows.length),
          cells: current.rows,
        },
      });
    }
  };

  for (const match of html.matchAll(TOKEN)) {
    const raw = match[0];
    if (raw.startsWith("<!--") || raw.startsWith("<![") || raw.startsWith("<!") || raw.startsWith("<?")) {
      continue;
    }
    const endTag = match[1]?.toLowerCase();
    const startTag = match[2]?.toLowerCase();
    if (endTag !== undefined) {
      if (skipStack.length > 0) {
        if (skipStack[skipStack.length - 1] === endTag) {
          skipStack.pop();
        }
        continue;
      }
      if (table !== undefined) {
        if (endTag === "td" || endTag === "th") {
          if (table.cell !== undefined && table.row !== undefined) {
            table.row.push(normalizeText(decodeEntities(table.cell.join(""))));
          }
          table.cell = undefined;
        } else if (endTag === "tr") {
          if (table.row !== undefined && table.row.length > 0) {
            const flags = table.rowHeaderFlags;
            table.rows.push(table.row);
            if (table.inThead) {
              table.headerRows = table.rows.length;
            } else if (
              table.rows.length === 1 &&
              flags.length > 0 &&
              flags.every(Boolean) &&
              table.headerRows === 0
            ) {
              table.headerRows = 1;
            }
          }
          table.row = undefined;
          table.rowHeaderFlags = [];
        } else if (endTag === "thead") {
          table.inThead = false;
        } else if (endTag === "table") {
          flushTable();
        }
        continue;
      }
      if (heading !== undefined && /^h[1-6]$/.test(endTag)) {
        flushHeading();
      } else if (endTag === "p") {
        flushParagraph();
      } else if (endTag === "li") {
        flushList();
      } else if (endTag === "pre") {
        flushPre();
      } else if (BLOCK_TAGS.has(endTag)) {
        flushParagraph();
      }
      continue;
    }
    if (startTag !== undefined) {
      const selfClosing = raw.endsWith("/>");
      if (skipStack.length > 0) {
        if (!VOID_TAGS.has(startTag) && !selfClosing && SKIP_TAGS.has(startTag)) {
          skipStack.push(startTag);
        }
        continue;
      }
      if (SKIP_TAGS.has(startTag)) {
        if (!selfClosing) {
          skipStack.push(startTag);
        }
        continue;
      }
      if (startTag === "br") {
        if (table?.cell !== undefined) {
          table.cell.push(" ");
        } else if (preParts !== undefined) {
          preParts.push("\n");
        } else if (heading !== undefined) {
          heading.parts.push(" ");
        } else {
          paragraph.push(" ");
        }
        continue;
      }
      if (table !== undefined) {
        if (startTag === "tbody" || startTag === "tfoot") {
          table.inThead = false;
        } else if (startTag === "thead") {
          table.inThead = true;
        } else if (startTag === "tr") {
          table.row = [];
          table.rowHeaderFlags = [];
        } else if (startTag === "td" || startTag === "th") {
          table.cell = [];
          table.rowHeaderFlags.push(startTag === "th");
        } else if (startTag === "table" && !selfClosing) {
          flushTable();
        }
        continue;
      }
      if (/^h[1-6]$/.test(startTag)) {
        flushParagraph();
        heading = { level: Number(startTag[1]), parts: [] };
      } else if (startTag === "p") {
        flushParagraph();
      } else if (startTag === "li") {
        flushParagraph();
        listParts = [];
      } else if (startTag === "pre") {
        flushParagraph();
        preParts = [];
      } else if (startTag === "table") {
        flushParagraph();
        table = { rows: [], headerRows: 0, rowHeaderFlags: [], inThead: false };
      } else if (BLOCK_TAGS.has(startTag)) {
        flushParagraph();
      }
      continue;
    }
    if (skipStack.length > 0) {
      continue;
    }
    if (table !== undefined) {
      table.cell?.push(raw);
    } else if (preParts !== undefined) {
      preParts.push(raw);
    } else if (heading !== undefined) {
      heading.parts.push(raw);
    } else if (listParts !== undefined) {
      listParts.push(raw);
    } else {
      paragraph.push(raw);
    }
  }
  if (table !== undefined) {
    flushTable();
  }
  flushHeading();
  flushList();
  flushPre();
  flushParagraph();

  return buildDocumentIr({
    documentVersionId: input.documentVersionId,
    title,
    parser: "html",
    parserVersion: "1.0.0",
    pageCount: 1,
    blocks,
  });
}

function location(): IrLocation {
  return { page: 1, bbox: [0, 0, 0, 0] };
}
