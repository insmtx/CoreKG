/** One printable passage row; no internal ids leave the module. */
export interface PassageListItem {
  publicId: string;
  sectionNo: number;
  content: string;
  contentType: string;
  headingPath: string[];
  pageStart: number | null;
  pageEnd: number | null;
}

export interface PassageListPage {
  items: PassageListItem[];
  nextCursor: string | null;
}

export interface PassageListPort {
  /** Read-only listing for the `/v3/documents/:id/passages` route. */
  listByVersion(input: {
    orgId: number;
    namespaceId: number;
    versionId: number;
    cursor?: string;
    limit: number;
  }): Promise<PassageListPage>;
  /** Chunk-level listing for human verification and the `/api/file/:id/chunk` facade. */
  listChunksByVersion(input: ChunkListInput): Promise<ChunkListPage>;
}

export interface ChunkListItem {
  publicId: string;
  passagePublicId: string;
  sequence: number;
  content: string;
  contentType: string;
  headingPath: string[];
  pageStart: number | null;
  pageEnd: number | null;
  tokenCount: number;
}

export interface ChunkListPage {
  items: ChunkListItem[];
  nextCursor: string | null;
}

export interface ChunkListInput {
  orgId: number;
  namespaceId: number;
  versionId: number;
  cursor?: string;
  limit: number;
  chunkPublicId?: string;
}
