import type { DocumentIr, IrBlock } from "@corekg/contracts";
import { estimateTokens } from "../domain/estimate.js";
import {
  CHUNKER_VERSION,
  HEADING_CHUNKER_VERSION,
  LEGACY_CHUNKER_VERSION,
  MAX_CHUNK_TOKENS,
  PASSAGE_TARGET_TOKENS,
  V2_CHUNKER_VERSION,
  WINDOW_CHUNKER_VERSION,
  WINDOW_CHUNK_TOKENS,
  WINDOW_OVERLAP_TOKENS,
  type ChunkDraft,
  type ChunkerVersionId,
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

/**
 * Default deterministic chunker (v3): coarse section boundaries, no per-list
 * item passages, bounded reading passages, exact source text without synthetic
 * heading lines (heading path is stored separately in `headingPath`).
 */
export function buildPassages(ir: DocumentIr): PassageDraft[] {
  return buildV3Passages(ir);
}

/** Frozen v2 chunker kept for rebuilding documents indexed before v3. */
export function buildV2Passages(ir: DocumentIr): PassageDraft[] {
  return buildSectionPassages(ir, V2_CHUNKER_VERSION, chunksOfV2, { splitLists: true });
}

/** Legacy v1 chunker kept for reprocessing documents indexed before v2. */
export function buildLegacyPassages(ir: DocumentIr): PassageDraft[] {
  return buildSectionPassages(ir, LEGACY_CHUNKER_VERSION, (blocks) =>
    chunksOf(blocks, { formulaStandalone: false }),
  );
}

/** Groups nested subsections under their top-level heading into one passage. */
export function buildHeadingPassages(ir: DocumentIr): PassageDraft[] {
  return buildSectionPassages(
    { ...ir, blocks: groupedBlocksOf(ir.blocks) },
    HEADING_CHUNKER_VERSION,
    (blocks) => chunksOf(blocks, { formulaStandalone: false }),
  );
}

/** Splits each section into fixed-size token windows with deterministic overlap. */
export function buildWindowPassages(ir: DocumentIr): PassageDraft[] {
  return buildSectionPassages(ir, WINDOW_CHUNKER_VERSION, windowChunksOf);
}

function buildV3Passages(ir: DocumentIr): PassageDraft[] {
  const passages: PassageDraft[] = [];
  for (const section of majorSectionsOf(ir.blocks)) {
    const rendered = section.blocks
      .map(renderedOf)
      .filter((block): block is RenderableBlock => block !== undefined);
    if (rendered.length === 0) {
      continue;
    }
    for (const group of packPassageBlocks(rendered)) {
      const body = group.map((block) => block.text).join("\n");
      const chunks = chunksOf(group, { formulaStandalone: true });
      if (chunks.length === 0) {
        continue;
      }
      const pages = group.map((block) => block.page);
      const first = group[0]!;
      passages.push({
        sectionNo: passages.length + 1,
        headingPath: section.headingPath,
        content: body,
        contentType: contentTypeOf(group),
        tokenCount: estimateTokens(body),
        pageStart: Math.min(...pages),
        pageEnd: Math.max(...pages),
        blockRefs: unique(group.map((block) => block.id)),
        firstBbox: first.bbox,
        chunkerVersion: CHUNKER_VERSION,
        chunks,
      });
    }
  }
  return passages;
}

/**
 * Picks the second observed heading level as the passage boundary so a
 * document with parts (h1) and chapters (h2) keeps chapters together with
 * their h3/h4 subheadings inlined as text instead of one tiny passage each.
 */
function majorSectionsOf(blocks: IrBlock[]): Section[] {
  const headingLevels = [
    ...new Set(
      blocks
        .filter((block) => block.type === "heading")
        .map((block) => block.level ?? 1),
    ),
  ].sort((a, b) => a - b);
  const boundaryLevel =
    headingLevels.length === 0
      ? undefined
      : headingLevels[Math.min(1, headingLevels.length - 1)]!;
  const sections: Section[] = [];
  const stack: Array<{ level: number; text: string }> = [];
  let current: Section | undefined;

  for (const block of blocks) {
    if (block.type === "header" || block.type === "footer") {
      continue;
    }
    if (block.type === "heading") {
      const level = block.level ?? 1;
      const text = block.text.trim() === "" ? "Untitled" : block.text.trim();
      const sectionBoundary = boundaryLevel ?? level;
      if (boundaryLevel === undefined || level <= boundaryLevel) {
        while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
          stack.pop();
        }
        stack.push({ level, text });
        current = {
          headingPath: stack
            .filter((entry) => entry.level <= sectionBoundary)
            .map((entry) => entry.text),
          blocks: [],
        };
        sections.push(current);
      } else {
        if (current === undefined) {
          current = { headingPath: [], blocks: [] };
          sections.push(current);
        }
        // Keep deep headings as exact text lines inside the passage body.
        current.blocks.push({ ...block, type: "paragraph", text });
      }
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

/** Packs consecutive text blocks into reading passages; tables/figures stay isolated. */
function packPassageBlocks(blocks: RenderableBlock[]): RenderableBlock[][] {
  const groups: RenderableBlock[][] = [];
  let current: RenderableBlock[] = [];
  let tokens = 0;
  const flush = (): void => {
    if (current.length > 0) {
      groups.push(current);
      current = [];
      tokens = 0;
    }
  };
  for (const block of blocks) {
    if (block.type === "table" || block.type === "figure") {
      flush();
      groups.push([block]);
      continue;
    }
    const cost = estimateTokens(block.text);
    if (current.length > 0 && tokens + cost > PASSAGE_TARGET_TOKENS) {
      flush();
    }
    current.push(block);
    tokens += cost;
    if (cost > PASSAGE_TARGET_TOKENS) {
      flush();
    }
  }
  flush();
  return groups;
}

function buildSectionPassages(
  ir: DocumentIr,
  chunkerVersion: ChunkerVersionId,
  chunksFor: (blocks: RenderableBlock[]) => ChunkDraft[],
  options: { splitLists?: boolean } = {},
): PassageDraft[] {
  const passages: PassageDraft[] = [];
  for (const section of sectionsOf(ir.blocks)) {
    const rendered = section.blocks
      .map(renderedOf)
      .filter((block): block is RenderableBlock => block !== undefined);
    if (rendered.length === 0) {
      continue;
    }
    const groups =
      options.splitLists === true && rendered.some((block) => block.type === "list")
        ? splitListGroups(rendered)
        : [rendered];
    for (const group of groups) {
      const chunks = chunksFor(group);
      if (chunks.length === 0) {
        continue;
      }
      const headingLine = section.headingPath.join(" / ");
      const body = group.map((block) => block.text).join("\n");
      const content = headingLine === "" ? body : `${headingLine}\n${body}`;
      const pages = group.map((block) => block.page);
      const first = group[0]!;
      passages.push({
        sectionNo: passages.length + 1,
        headingPath: section.headingPath,
        content,
        contentType: contentTypeOf(group),
        tokenCount: estimateTokens(content),
        pageStart: Math.min(...pages),
        pageEnd: Math.max(...pages),
        blockRefs: unique(group.map((block) => block.id)),
        firstBbox: first.bbox,
        chunkerVersion,
        chunks,
      });
    }
  }
  return passages;
}

/**
 * Fine-grained v2 passages: each numbered list item becomes its own passage
 * (repeating the heading path) while consecutive non-list blocks stay grouped.
 */
function splitListGroups(blocks: RenderableBlock[]): RenderableBlock[][] {
  const groups: RenderableBlock[][] = [];
  let current: RenderableBlock[] = [];
  const flush = (): void => {
    if (current.length > 0) {
      groups.push(current);
      current = [];
    }
  };
  for (const block of blocks) {
    if (block.type === "list") {
      flush();
      groups.push([block]);
    } else {
      current.push(block);
    }
  }
  flush();
  return groups;
}

/** Rewrites nested headings as inline heading blocks so only top-level headings start sections. */
function groupedBlocksOf(blocks: IrBlock[]): IrBlock[] {
  let topLevel: number | undefined;
  for (const block of blocks) {
    if (block.type === "heading") {
      const level = block.level ?? 1;
      topLevel = topLevel === undefined ? level : Math.min(topLevel, level);
    }
  }
  const rootLevel = topLevel ?? 1;
  const grouped: IrBlock[] = [];
  for (const block of blocks) {
    if (
      block.type === "heading" &&
      (block.level ?? 1) > rootLevel &&
      block.text.trim() !== ""
    ) {
      grouped.push({ ...block, type: "paragraph", text: block.text.trim() });
      continue;
    }
    grouped.push(block);
  }
  return grouped;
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

function chunksOf(
  blocks: RenderableBlock[],
  options: { formulaStandalone?: boolean } = {},
): ChunkDraft[] {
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
    if (
      block.type === "figure" ||
      (options.formulaStandalone === true && block.type === "formula")
    ) {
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

/**
 * V2 chunking: tables/figure/formula are isolated like v1, while text blocks
 * are packed at sentence boundaries so a chunk never cuts a sentence unless a
 * single sentence exceeds the token budget.
 */
function chunksOfV2(blocks: RenderableBlock[]): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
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

  let buffer = "";
  let bufferRefs: string[] = [];
  let lastUnit = "";
  const flush = (): void => {
    if (buffer === "") {
      return;
    }
    push(buffer, bufferRefs);
    buffer = "";
    bufferRefs = [];
    lastUnit = "";
  };
  const appendUnit = (unit: string, blockId: string): void => {
    const separator = buffer === "" ? "" : sentenceSeparator(lastUnit, unit);
    const next = `${buffer}${separator}${unit}`;
    buffer = next;
    bufferRefs.push(blockId);
    lastUnit = unit;
  };

  for (const block of blocks) {
    if (block.type === "table") {
      flush();
      for (const part of splitTable(block)) {
        push(part, [block.id]);
      }
      continue;
    }
    if (block.type === "figure" || block.type === "formula") {
      flush();
      push(block.text, [block.id]);
      continue;
    }
    for (const unit of splitSentences(block.text)) {
      const unitTokens = estimateTokens(unit);
      if (unitTokens > MAX_CHUNK_TOKENS) {
        flush();
        for (const piece of hardSplit(unit)) {
          push(piece, [block.id]);
        }
        continue;
      }
      const separator = buffer === "" ? "" : sentenceSeparator(lastUnit, unit);
      if (
        buffer !== "" &&
        estimateTokens(`${buffer}${separator}${unit}`) > MAX_CHUNK_TOKENS
      ) {
        flush();
      }
      appendUnit(unit, block.id);
    }
  }
  flush();
  return chunks;
}

/** Splits text into sentence units while keeping punctuation with its sentence. */
function splitSentences(text: string): string[] {
  const units: string[] = [];
  let start = 0;
  const sentenceEnd = new Set(["。", "！", "？", "!", "?", "；", ";"]);
  const closing = new Set(["”", "’", '"', "'", "）", ")", "】", "]"]);
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (sentenceEnd.has(char)) {
      let end = index + 1;
      while (end < text.length && closing.has(text[end]!)) {
        end += 1;
      }
      const unit = text.slice(start, end).trim();
      if (unit !== "") {
        units.push(unit);
      }
      start = end;
      index = end - 1;
      continue;
    }
    if (char === "\n" || char === "\r") {
      const unit = text.slice(start, index).trim();
      if (unit !== "") {
        units.push(unit);
      }
      start = index + 1;
    }
  }
  const tail = text.slice(start).trim();
  if (tail !== "") {
    units.push(tail);
  }
  return units;
}

function sentenceSeparator(previous: string, next: string): string {
  if (previous === "") {
    return "";
  }
  return /[A-Za-z0-9]$/u.test(previous) && /^[A-Za-z0-9]/u.test(next) ? " " : "";
}

function windowChunksOf(blocks: RenderableBlock[]): ChunkDraft[] {
  const body = blocks.map((block) => block.text).join("\n");
  const chars = Array.from(body);
  const spans: Array<{ id: string; start: number; end: number }> = [];
  let cursor = 0;
  for (const [index, block] of blocks.entries()) {
    const start = cursor;
    cursor += Array.from(block.text).length;
    spans.push({ id: block.id, start, end: cursor });
    if (index < blocks.length - 1) {
      cursor += 1;
    }
  }

  const maxChars = WINDOW_CHUNK_TOKENS * 2;
  const overlapChars = Math.min(WINDOW_OVERLAP_TOKENS * 2, maxChars - 1);
  const chunks: ChunkDraft[] = [];
  let start = 0;
  while (start < chars.length) {
    const end = Math.min(chars.length, start + maxChars);
    const content = chars.slice(start, end).join("").trim();
    if (content !== "") {
      const refs = spans
        .filter((span) => span.start < end && span.end > start)
        .map((span) => span.id);
      chunks.push({
        sequence: chunks.length,
        content,
        tokenCount: estimateTokens(content),
        blockRefs: unique(refs),
      });
    }
    if (end >= chars.length) {
      break;
    }
    start = end - overlapChars;
  }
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
