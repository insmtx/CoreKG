import type { DocumentIr, IrBlock } from "@corekg/contracts";
import { estimateTokens } from "../domain/estimate.js";
import {
  MAX_CHUNK_TOKENS,
  type ChunkDraft,
  type PassageContentType,
  type PassageDraft,
  type RenderableBlock,
} from "../domain/passage.js";

interface Section {
  headingPath: string[];
  blocks: IrBlock[];
}

const TEXT_TYPES = new Set([
  "paragraph",
  "list",
  "formula",
  "code",
  "caption",
  "chart",
  "unknown",
]);

/** Groups IR blocks into heading sections and chunks each section deterministically. */
export function buildPassages(ir: DocumentIr): PassageDraft[] {
  const passages: PassageDraft[] = [];
  for (const section of sectionsOf(ir.blocks)) {
    const rendered = section.blocks
      .map(renderedOf)
      .filter((block): block is RenderableBlock => block !== undefined);
    if (rendered.length === 0) {
      continue;
    }
    const chunks = chunksOf(rendered);
    if (chunks.length === 0) {
      continue;
    }
    const headingLine = section.headingPath.join(" / ");
    const body = rendered.map((block) => block.text).join("\n");
    const content = headingLine === "" ? body : `${headingLine}\n${body}`;
    const pages = rendered.map((block) => block.page);
    const first = rendered[0]!;
    passages.push({
      sectionNo: passages.length + 1,
      headingPath: section.headingPath,
      content,
      contentType: contentTypeOf(rendered),
      tokenCount: estimateTokens(content),
      pageStart: Math.min(...pages),
      pageEnd: Math.max(...pages),
      blockRefs: unique(rendered.map((block) => block.id)),
      firstBbox: first.bbox,
      chunks,
    });
  }
  return passages;
}

function sectionsOf(blocks: IrBlock[]): Section[] {
  const sections: Section[] = [];
  const stack: Array<{ level: number; text: string }> = [];
  let current: Section | undefined;

  for (const block of blocks) {
    if (block.type === "header" || block.type === "footer") {
      continue;
    }
    if (block.type === "heading") {
      const level = block.level ?? 1;
      while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
        stack.pop();
      }
      stack.push({ level, text: block.text.trim() === "" ? "Untitled" : block.text.trim() });
      current = { headingPath: stack.map((entry) => entry.text), blocks: [] };
      sections.push(current);
      continue;
    }
    if (current === undefined) {
      current = { headingPath: [], blocks: [] };
      sections.push(current);
    }
    current.blocks.push(block);
  }
  return sections;
}

function renderedOf(block: IrBlock): RenderableBlock | undefined {
  const location = block.location;
  const base = {
    id: block.id,
    type: block.type,
    page: location.page,
    bbox: location.bbox as [number, number, number, number],
  };
  if (block.type === "table") {
    const text = renderTable(block);
    return text === undefined
      ? undefined
      : { ...base, text, headerRows: block.table?.header_rows ?? 0 };
  }
  if (block.type === "figure") {
    const text = (block.figure?.caption ?? "").trim() || block.text.trim() || "[figure]";
    return { ...base, text };
  }
  if (block.type === "heading" || !TEXT_TYPES.has(block.type)) {
    return undefined;
  }
  const text = block.text.trim();
  return text === "" ? undefined : { ...base, text };
}

function renderTable(block: IrBlock): string | undefined {
  const rows = tableRowsFromIr(block);
  return rows.length === 0 ? undefined : rows.join("\n");
}

function tableRowsFromIr(block: IrBlock): string[] {
  const table = block.table;
  if (table === undefined) {
    return [];
  }
  return table.cells.map((row) => row.map((cell) => cell.trim()).join(" | "));
}

function chunksOf(blocks: RenderableBlock[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  let buffer: RenderableBlock[] = [];
  let bufferTokens = 0;

  const push = (content: string, blockRefs: string[]): void => {
    const trimmed = content.trim();
    if (trimmed === "") {
      return;
    }
    chunks.push({
      sequence: chunks.length,
      content: trimmed,
      tokenCount: estimateTokens(trimmed),
      blockRefs: unique(blockRefs),
    });
  };
  const flush = (): void => {
    if (buffer.length === 0) {
      return;
    }
    push(
      buffer.map((block) => block.text).join("\n"),
      buffer.map((block) => block.id),
    );
    buffer = [];
    bufferTokens = 0;
  };

  for (const block of blocks) {
    if (block.type === "table") {
      flush();
      for (const part of splitTable(block)) {
        push(part, [block.id]);
      }
      continue;
    }
    if (block.type === "figure") {
      flush();
      push(block.text, [block.id]);
      continue;
    }
    const tokens = estimateTokens(block.text);
    if (tokens > MAX_CHUNK_TOKENS) {
      flush();
      for (const part of splitText(block.text)) {
        push(part, [block.id]);
      }
      continue;
    }
    if (bufferTokens + tokens > MAX_CHUNK_TOKENS) {
      flush();
    }
    buffer.push(block);
    bufferTokens += tokens;
  }
  flush();
  return chunks;
}

/** Keeps the header rows at the top of every part so a split table stays readable. */
function splitTable(block: RenderableBlock): string[] {
  const rows = block.text.split("\n");
  const headerCount = Math.min(block.headerRows ?? 0, rows.length);
  const header = rows.slice(0, headerCount);
  const body = rows.slice(headerCount);
  if (body.length === 0) {
    return [header.join("\n")];
  }
  const parts: string[] = [];
  let current: string[] = [];
  const contentOf = (rowsToJoin: string[]): string => [...header, ...rowsToJoin].join("\n");
  for (const row of body) {
    // shortcut: one row larger than the budget stays an oversized chunk; split
    // cells only if a real table hits an embedding length error.
    if (current.length > 0 && estimateTokens(contentOf([...current, row])) > MAX_CHUNK_TOKENS) {
      parts.push(contentOf(current));
      current = [];
    }
    current.push(row);
  }
  if (current.length > 0) {
    parts.push(contentOf(current));
  }
  return parts;
}

function splitText(text: string): string[] {
  if (estimateTokens(text) <= MAX_CHUNK_TOKENS) {
    return [text];
  }
  const units = text
    .split(/(?<=[。！？!?])|\n+/u)
    .map((unit) => unit.trim())
    .filter((unit) => unit !== "");
  const parts: string[] = [];
  let current = "";
  let tokens = 0;
  const flush = (): void => {
    if (current.trim() !== "") {
      parts.push(current.trim());
    }
    current = "";
    tokens = 0;
  };
  for (const unit of units) {
    const unitTokens = estimateTokens(unit);
    if (unitTokens > MAX_CHUNK_TOKENS) {
      flush();
      for (const piece of hardSplit(unit)) {
        parts.push(piece);
      }
      continue;
    }
    if (tokens + unitTokens > MAX_CHUNK_TOKENS) {
      flush();
    }
    current += unit;
    tokens += unitTokens;
  }
  flush();
  return parts;
}

function hardSplit(text: string): string[] {
  const chars = Array.from(text);
  const size = MAX_CHUNK_TOKENS * 2;
  const parts: string[] = [];
  for (let index = 0; index < chars.length; index += size) {
    const part = chars.slice(index, index + size).join("").trim();
    if (part !== "") {
      parts.push(part);
    }
  }
  return parts;
}

function contentTypeOf(blocks: RenderableBlock[]): PassageContentType {
  const hasText = blocks.some((block) => block.type !== "table" && block.type !== "figure");
  const hasTable = blocks.some((block) => block.type === "table");
  const hasFigure = blocks.some((block) => block.type === "figure");
  if (hasTable && (hasText || hasFigure)) {
    return "mixed";
  }
  if (hasFigure && hasText) {
    return "mixed";
  }
  if (hasTable) {
    return "table";
  }
  if (hasFigure) {
    return "figure";
  }
  return "text";
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
