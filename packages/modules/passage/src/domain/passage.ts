export const CHUNKER_VERSION = "v1";
export const HEADING_CHUNKER_VERSION = "heading-v1";
export const WINDOW_CHUNKER_VERSION = "window-v1";
export const CHUNKER_VERSION_IDS = [
  CHUNKER_VERSION,
  HEADING_CHUNKER_VERSION,
  WINDOW_CHUNKER_VERSION,
] as const;
export const MAX_CHUNK_TOKENS = 512;
export const WINDOW_CHUNK_TOKENS = 256;
export const WINDOW_OVERLAP_TOKENS = 64;
export const EMBED_DIMENSIONS = 1024;

export type ChunkerVersionId = (typeof CHUNKER_VERSION_IDS)[number];
export type PassageContentType = "text" | "table" | "figure" | "mixed";

export interface ChunkDraft {
  /** Zero-based position within the passage. */
  sequence: number;
  content: string;
  tokenCount: number;
  blockRefs: string[];
}

export interface PassageDraft {
  /** One-based position within the document version. */
  sectionNo: number;
  headingPath: string[];
  content: string;
  contentType: PassageContentType;
  tokenCount: number;
  pageStart: number;
  pageEnd: number;
  blockRefs: string[];
  /** Location of the first block, used for passage evidence. */
  firstBbox: [number, number, number, number];
  /** Strategy id persisted as chunker_version for this passage and its chunks. */
  chunkerVersion: string;
  chunks: ChunkDraft[];
}

export interface RenderableBlock {
  id: string;
  type: string;
  text: string;
  page: number;
  bbox: [number, number, number, number];
  /** Table header rows, when the block is a table. */
  headerRows?: number;
}
