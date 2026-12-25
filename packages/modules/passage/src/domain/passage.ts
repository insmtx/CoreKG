/** Current default: section-based passages with coarse heading boundaries. */
export const CHUNKER_VERSION = "v3";
/** Frozen legacy strategy kept for rebuilding documents indexed before v2. */
export const LEGACY_CHUNKER_VERSION = "v1";
/** Frozen v2 strategy (per-list-item passages) kept for reproducible rebuilds. */
export const V2_CHUNKER_VERSION = "v2";
export const HEADING_CHUNKER_VERSION = "heading-v1";
export const WINDOW_CHUNKER_VERSION = "window-v1";
export const CHUNKER_VERSION_IDS = [
  LEGACY_CHUNKER_VERSION,
  V2_CHUNKER_VERSION,
  CHUNKER_VERSION,
  HEADING_CHUNKER_VERSION,
  WINDOW_CHUNKER_VERSION,
] as const;
export const MAX_CHUNK_TOKENS = 512;
/** Target token budget for one v3 reading passage before chunks are built. */
export const PASSAGE_TARGET_TOKENS = 800;
export const WINDOW_CHUNK_TOKENS = 256;
export const WINDOW_OVERLAP_TOKENS = 64;
export const EMBED_DIMENSIONS = 1024;
export const DEFAULT_EMBED_BATCH_SIZE = 16;
export const MAX_EMBED_BATCH_SIZE = 64;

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
