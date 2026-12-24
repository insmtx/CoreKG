export interface PassageSearchFilter {
  orgId: number;
  namespaceIds?: number[];
  /** Documents explicitly denied for the caller; pushed into SQL. */
  deniedDocumentIds: number[];
  /** Subject ids used against `chunks.acl_read`. */
  subjectIds: number[];
  /** Department ids (self + ancestors) used against `chunks.acl_dept_read`. */
  departmentIds?: number[];
  query: string;
  limit: number;
  /** Minimum cosine similarity for vector candidates; null/0 disables filtering. */
  minSimilarity?: number | null;
  /** Required for vector search; point-in-time primary embedding profile. */
  profileId: number | null;
}

export interface PassageHit {
  chunkId: number;
  passageId: number;
  passagePublicId: string;
  documentId: number;
  documentPublicId: string;
  documentTitle?: string | undefined;
  documentVersionId: number;
  documentVersionPublicId: string;
  namespaceId: number;
  content: string;
  contentType: string;
  headingPath: string[];
  pageStart: number | null;
  pageEnd: number | null;
  blockRefs: string[];
  aclTruncated: boolean;
  /** Passage creation time, used only for context recency weighting. */
  createdAt?: Date;
  /** Token count stored at indexing time; context budget uses it as-is. */
  tokenCount?: number;
  /** Ranking score; larger is better. */
  score: number;
}

export interface PassageSearchPort {
  keyword(filter: PassageSearchFilter): Promise<PassageHit[]>;
  vector(filter: PassageSearchFilter, embedding: number[]): Promise<PassageHit[]>;
  vectorAvailable(): Promise<{ enabled: boolean; reason: string }>;
}
