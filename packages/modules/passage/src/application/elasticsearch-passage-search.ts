import type { PassageSearchFilter, PassageHit } from "./search-port.js";
import type {
  ElasticsearchChunkClient,
  ElasticsearchKeywordPort,
  EsSearchHit,
} from "./elasticsearch-ports.js";

function arrayOfStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function hitOf(hit: EsSearchHit): PassageHit | undefined {
  const source = hit._source;
  if (source === undefined) {
    return undefined;
  }
  const chunkId = Number(source.chunk_id);
  const passageId = Number(source.passage_id);
  if (!Number.isInteger(chunkId) || !Number.isInteger(passageId)) {
    return undefined;
  }
  const createdAt =
    typeof source.created_at === "string" && source.created_at !== ""
      ? new Date(source.created_at)
      : undefined;
  return {
    chunkId,
    passageId,
    passagePublicId: String(source.passage_public_id ?? ""),
    documentId: Number(source.document_id ?? 0),
    documentPublicId: String(source.document_public_id ?? ""),
    ...(typeof source.document_title === "string"
      ? { documentTitle: source.document_title }
      : {}),
    documentVersionId: Number(source.document_version_id ?? 0),
    documentVersionPublicId: String(source.document_version_public_id ?? ""),
    namespaceId: Number(source.namespace_id ?? 0),
    content: String(source.passage_content ?? source.content ?? ""),
    contentType: String(source.content_type ?? "text"),
    headingPath: arrayOfStrings(source.heading_path),
    pageStart: nullableNumber(source.page_start),
    pageEnd: nullableNumber(source.page_end),
    blockRefs: arrayOfStrings(source.block_refs),
    aclTruncated: source.acl_truncated === true,
    ...(createdAt === undefined || Number.isNaN(createdAt.getTime()) ? {} : { createdAt }),
    ...(typeof source.token_count === "number" ? { tokenCount: source.token_count } : {}),
    score: Number(hit._score ?? 0),
  };
}

/** Elasticsearch keyword retriever; returns the same normalized shape as the PG search port. */
export class ElasticsearchPassageSearch implements ElasticsearchKeywordPort {
  constructor(
    private readonly deps: {
      client: ElasticsearchChunkClient;
      index: string;
    },
  ) {}

  async keyword(filter: PassageSearchFilter): Promise<PassageHit[]> {
    const namespaceIds = filter.namespaceIds ?? [];
    if (namespaceIds.length === 0) {
      return [];
    }
    const query = {
      size: filter.limit,
      track_total_hits: false,
      _source: true,
      query: {
        bool: {
          filter: [
            { term: { org_id: filter.orgId } },
            { terms: { namespace_id: namespaceIds } },
            { term: { status: "active" } },
            { term: { document_status: "active" } },
            { term: { version_status: "active" } },
            { term: { passage_status: "active" } },
            { terms: { chunk_status: ["embedded", "lexical"] } },
            {
              bool: {
                should: [
                  { term: { visibility: "space" } },
                  { terms: { acl_read: filter.subjectIds } },
                  { terms: { acl_dept_read: filter.departmentIds ?? [] } },
                  { term: { acl_org: true } },
                  { term: { acl_truncated: true } },
                ],
                minimum_should_match: 1,
              },
            },
          ],
          ...(filter.deniedDocumentIds.length === 0
            ? {}
            : { must_not: [{ terms: { document_id: filter.deniedDocumentIds } }] }),
          must: [
            {
              multi_match: {
                query: filter.query,
                fields: ["content^2", "heading_path^1.5", "document_title^6"],
                type: "best_fields",
              },
            },
          ],
        },
      },
    };
    const response = (await this.deps.client.search(this.deps.index, query)) as {
      hits?: { hits?: EsSearchHit[] };
    };
    const hits = response.hits?.hits ?? [];
    return hits
      .map(hitOf)
      .filter((hit): hit is PassageHit => hit !== undefined);
  }
}
