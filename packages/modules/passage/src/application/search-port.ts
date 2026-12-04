export interface PassageSearchFilter {
  orgId: number;
  spaceIds: number[];
  /** Documents explicitly denied for the caller; pushed into SQL. */
  deniedDocumentIds: number[];
  /** Subject ids used against `chunks.acl_read`. */
  subjectIds: number[];
  query: string;
  limit: number;
  /** Required for vector search; point-in-time primary embedding profile. */
  profileId: number | null;
}

export interface PassageHit {
  chunkId: number;
  passageId: number;
  passagePublicId: string;
  documentId: number;
  documentPublicId: string;
  documentVersionId: number;
  documentVersionPublicId: string;
  spaceId: number;
  content: string;
  contentType: string;
  pageStart: number | null;
  pageEnd: number | null;
  blockRefs: string[];
  aclTruncated: boolean;
  /** Ranking score; larger is better. */
  score: number;
}

export interface PassageSearchPort {
  keyword(filter: PassageSearchFilter): Promise<PassageHit[]>;
  vector(filter: PassageSearchFilter, embedding: number[]): Promise<PassageHit[]>;
  vectorAvailable(): Promise<{ enabled: boolean; reason: string }>;
}
