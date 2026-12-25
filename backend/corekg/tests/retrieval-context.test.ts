import { describe, expect, it } from "vitest";
import { ContextService } from "@corekg/context";
import type { PassageHit } from "@corekg/passage";
import { RetrievalService, type RetrievalServiceDeps } from "@corekg/retrieval";

const hit = (passageId: number, headingPath: string[]): PassageHit => ({
  chunkId: passageId,
  passageId,
  passagePublicId: `P${passageId}`,
  documentId: 1,
  documentPublicId: "D1",
  documentVersionId: 1,
  documentVersionPublicId: "V1",
  namespaceId: 10,
  content: `${headingPath.join(" ")} 内容`,
  contentType: "text",
  headingPath,
  pageStart: null,
  pageEnd: null,
  blockRefs: [],
  aclTruncated: false,
  score: 1,
});

function retrievalService(): RetrievalService {
  const deps: RetrievalServiceDeps = {
    search: {
      vectorAvailable: async () => ({ enabled: true, reason: "" }),
      keyword: async () => [
        hit(1, ["第一部分 总则"]),
        hit(2, ["第二部分 技术要求"]),
      ],
      vector: async () => [],
    },
    qa: {
      search: async () => [
        {
          publicId: "QA1",
          namespaceId: 10,
          question: "第一部分 总则 是什么",
          answer: "标准问答对答案",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          score: 0.9,
        },
      ],
    },
    acl: {
      filterNamespaces: async ({ namespaceIds }) => ({
        allowedNamespaceIds: namespaceIds,
        skippedNamespaceIds: [],
        deniedDocumentIds: [],
      }),
      canReadDocuments: async () => new Set<number>(),
    },
    embedder: {
      embed: async () => ({ profileId: 7, vector: [0.1, 0.2] }),
    },
    reranker: {
      rerank: async ({ documents }) => documents.map((_, index) => ({ index, score: 1 - index })),
    },
    evidence: {
      byPassages: async () => new Map(),
    },
  };
  return new RetrievalService(deps);
}

describe("ContextService with retrieval scope", () => {
  it("keeps QA hits and narrows passages when template keywords are appended", async () => {
    const context = new ContextService({ retrieval: retrievalService() });
    const result = await context.resolve({
      orgId: 1,
      namespaceIds: [10],
      subject: { type: "user", id: 2 },
      task: {
        type: "qa",
        subjects: [{ type: "query", name: "第一部分 总则 讲了什么" }],
      },
    });

    expect(
      result.items.map((item) =>
        item.kind === "qa" ? `qa:${item.qaPublicId}` : `passage:${item.passagePublicId}`,
      ).sort(),
    ).toEqual(["passage:P1", "qa:QA1"]);
  });
});
