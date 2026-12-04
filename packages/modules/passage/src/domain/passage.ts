export const CHUNKER_VERSION = "v1";
export const MAX_CHUNK_TOKENS = 512;
export const EMBED_DIMENSIONS = 1024;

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
