import { describe, expect, it } from "vitest";
import { ElasticsearchPassageSearch } from "../src/application/elasticsearch-passage-search.js";
import type {
  ElasticsearchChunkClient,
  EsSearchResponse,
} from "../src/application/elasticsearch-ports.js";
import type { PassageSearchFilter } from "../src/application/search-port.js";

function filter(overrides: Partial<PassageSearchFilter> = {}): PassageSearchFilter {
  return {
    orgId: 1,
    namespaceIds: [2],
    deniedDocumentIds: [9],
    subjectIds: [7],
    query: "项目背景",
    limit: 50,
    profileId: null,
    ...overrides,
  };
}

describe("ElasticsearchPassageSearch", () => {
  it("queries the configured index with ACL, org, namespace and denial filters", async () => {
    let seenIndex: string | undefined;
    let seenBody: unknown;
    const client: ElasticsearchChunkClient = {
      async search(index, body): Promise<EsSearchResponse> {
        seenIndex = index;
        seenBody = body;
        return {
          hits: {
            hits: [
              {
                _id: "10",
                _score: 2.5,
                _source: {
                  chunk_id: 10,
                  passage_id: 11,
                  passage_public_id: "Pp11",
                  document_id: 12,
                  document_public_id: "Dd12",
                  document_version_id: 13,
                  document_version_public_id: "Vv13",
                  namespace_id: 2,
                  content: "chunk text",
                  passage_content: "passage text",
                  content_type: "text",
                  heading_path: ["1. 概述", "1.1 项目背景"],
                  page_start: 1,
                  page_end: 1,
                  block_refs: ["b1"],
                  acl_truncated: false,
                  created_at: "2026-12-21T00:00:00.000Z",
                  token_count: 12,
                },
              },
            ],
          },
        };
      },
      async bulk() {},
      async deleteByQuery() {},
    };
    const search = new ElasticsearchPassageSearch({ client, index: "ke_test_v3" });
    const hits = await search.keyword(filter());

    expect(seenIndex).toBe("ke_test_v3");
    expect(JSON.stringify(seenBody)).toContain("acl_truncated");
    expect(JSON.stringify(seenBody)).toContain("namespace_id");
    expect(JSON.stringify(seenBody)).toContain("document_id");
    expect(hits).toEqual([
      {
        chunkId: 10,
        passageId: 11,
        passagePublicId: "Pp11",
        documentId: 12,
        documentPublicId: "Dd12",
        documentVersionId: 13,
        documentVersionPublicId: "Vv13",
        namespaceId: 2,
        content: "passage text",
        contentType: "text",
        headingPath: ["1. 概述", "1.1 项目背景"],
        pageStart: 1,
        pageEnd: 1,
        blockRefs: ["b1"],
        aclTruncated: false,
        createdAt: new Date("2026-12-21T00:00:00.000Z"),
        tokenCount: 12,
        score: 2.5,
      },
    ]);
  });

  it("returns empty without querying when no namespace is allowed", async () => {
    let calls = 0;
    const client: ElasticsearchChunkClient = {
      async search() {
        calls += 1;
        return {};
      },
      async bulk() {},
      async deleteByQuery() {},
    };
    const search = new ElasticsearchPassageSearch({ client, index: "ke_test_v3" });
    expect(await search.keyword(filter({ namespaceIds: [] }))).toEqual([]);
    expect(calls).toBe(0);
  });
});
