/** One printable passage row; no internal ids leave the module. */
export interface PassageListItem {
  publicId: string;
  sectionNo: number;
  content: string;
  contentType: string;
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
    /** @deprecated use namespaceId */
    spaceId?: number;
    versionId: number;
    cursor?: string;
    limit: number;
  }): Promise<PassageListPage>;
}
