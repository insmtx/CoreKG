import { describe, expect, it } from "vitest";
import { AppError, type NamespacePluginGate } from "@corekg/framework";
import type { PassageHit, PassageSearchFilter } from "@corekg/passage";
import { RetrievalService } from "../src/application/retrieval-service.js";
import type { RetrievalItem } from "../src/domain/retrieval.js";
import type { RetrievalServiceDeps } from "../src/application/ports.js";

function pluginGate(
  disabled: Iterable<string> = [],
  fail = false,
): NamespacePluginGate {
  const keys = new Set(disabled);
  return {
    isEnabled: async (namespaceId, key) => {
      if (fail) {
        throw new Error("gate unavailable");
      }
      return !keys.has(`${namespaceId}:${key}`);
    },
    isAnyEnabled: async (namespaceId, candidates) => {
      if (fail) {
        throw new Error("gate unavailable");
      }
      return candidates.some((key) => !keys.has(`${namespaceId}:${key}`));
    },
    requireEnabled: async (namespaceId, key) => {
      if (fail || keys.has(`${namespaceId}:${key}`)) {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      }
    },
  };
}

const hit = (chunkId: number, passageId: number, overrides: Partial<PassageHit> = {}): PassageHit => ({
  chunkId,
  passageId,
  passagePublicId: `P${passageId}`,
  documentId: passageId,
  documentPublicId: `D${passageId}`,
  documentVersionId: passageId,
  documentVersionPublicId: `V${passageId}`,
  namespaceId: 1,
  content: `content ${passageId}`,
  contentType: "text",
  headingPath: [],
  pageStart: null,
  pageEnd: null,
  blockRefs: [],
  aclTruncated: false,
  score: 1,
  ...overrides,
});

type PassageItem = Extract<RetrievalItem, { kind: "passage" }>;

function passageIds(items: RetrievalItem[]): number[] {
  return items.flatMap((item) => (item.kind === "passage" ? [item.passageId] : []));
}

function passageItem(items: RetrievalItem[], passageId: number): PassageItem | undefined {
  return items.find(
    (item): item is PassageItem =>
      item.kind === "passage" && item.passageId === passageId,
  );
}

function publicIds(items: RetrievalItem[]): string[] {
  return items.map((item) => {
    if (item.kind === "qa") return item.qaPublicId;
    if (item.kind === "passage") return item.passagePublicId;
    return item.publicId;
  });
}

function service(overrides: Partial<RetrievalServiceDeps> = {}): RetrievalService {
  const deps: RetrievalServiceDeps = {
    search: {
      vectorAvailable: async () => ({ enabled: true, reason: "" }),
      keyword: async () => [],
      vector: async () => [],
    },
    qa: { search: async () => [] },
    acl: {
      filterNamespaces: async () => ({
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
    ...overrides,
  };
  return new RetrievalService(deps);
}

const input = {
  orgId: 1,
  namespaceId: 1,
  query: "hello",
  aclSubject: { type: "user" as const, id: 9 },
};

describe("RetrievalService", () => {
  it("ranks a section heading match above title-only matches and demotes TOC hits", async () => {
    const seenDocs: string[] = [];
    const toc = Array.from({ length: 5 }, (_, index) => `第${index + 1}章 概述 ${index + 1}`).join("\n");
    const result = await service({
      config: { rerankCandidates: 1 },
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(1, 1, {
            documentTitle: "钻机技术协议.docx",
            headingPath: ["第一部分钻机技术方案", "2适用标准"],
            content: "第一部分钻机技术方案 2适用标准 所有标准以其最新有效版本为准",
          }),
          hit(2, 2, {
            documentTitle: "钻机技术协议.docx",
            headingPath: ["第二部分钻机主要部件技术性能及结构", "动力猫道（用户自备）"],
            content: "第二部分钻机主要部件技术性能及结构 动力猫道 基本参数",
          }),
          hit(3, 3, {
            documentTitle: "钻机技术协议.docx",
            headingPath: ["目录"],
            content: `目录\n${toc}`,
          }),
        ],
        vector: async () => [],
      },
      reranker: {
        rerank: async ({ documents }) => {
          seenDocs.push(...documents);
          return documents.map((_, index) => ({ index, score: 0.5 }));
        },
      },
    }).query({ ...input, query: "钻机技术协议第二部分内容是什么", topK: 3 });

    expect(seenDocs.some((doc) => doc.includes("动力猫道"))).toBe(true);
    // An explicit part reference scopes candidates to matching headings only.
    expect(passageIds(result.items)).toEqual([2]);
  });

  it("prioritizes exact filename matches and sends titles to the reranker", async () => {
    let rerankDocs: string[] = [];
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(1, 1, {
            documentTitle: "随机资料清单.docx",
            content: "随机资料包含以下文件",
          }),
          hit(2, 2, {
            documentTitle: "配套清单及随机文件.docx",
            content: "设备清单表格",
          }),
        ],
        vector: async () => [],
      },
      reranker: {
        rerank: async ({ documents }) => {
          rerankDocs = documents;
          // The reranker prefers the non-title candidate; title match must still win.
          return documents.map((_, index) => ({ index, score: index === 0 ? 0.99 : 0.1 }));
        },
      },
    }).query({ ...input, query: "配套清单及随机文件" });
    expect(rerankDocs[1]).toContain("配套清单及随机文件.docx");
    expect(publicIds(result.items)[0]).toBe("P2");
    expect(result.items[0]?.scores.rerank).toBe(0.1);
    expect(publicIds(result.items)[1]).toBe("P1");
  });

  it("attaches structured content blocks resolved from the version IR", async () => {
    let requested: Array<{ key: number; blockRefs: string[] }> = [];
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1, { blockRefs: ["b2"] })],
        vector: async () => [],
      },
      assets: {
        resolve: async ({ items }) => {
          requested = items.map((item) => ({ key: item.key, blockRefs: item.blockRefs }));
          return new Map([
            [
              1,
              [
                {
                  block_id: "b2",
                  type: "table",
                  page: 1,
                  bbox: [0, 0, 10, 10],
                  table: { header_rows: 1, cells: [["名称", "数量"], ["钻机", "1"]] },
                },
              ],
            ],
          ]);
        },
      },
    }).query(input);
    expect(requested).toEqual([{ key: 1, blockRefs: ["b2"] }]);
    expect(result.items[0]).toMatchObject({ kind: "passage" });
    expect(passageItem(result.items, 1)?.contentBlocks).toEqual([
      {
        block_id: "b2",
        type: "table",
        page: 1,
        bbox: [0, 0, 10, 10],
        table: { header_rows: 1, cells: [["名称", "数量"], ["钻机", "1"]] },
      },
    ]);
    expect(result.items[0]?.content).toBe("content 1");
  });

  it("clips long passages before sending them to the reranker", async () => {
    let seen: string[] = [];
    const longContent = "甲".repeat(5000);
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1, { content: longContent })],
        vector: async () => [],
      },
      reranker: {
        rerank: async ({ documents }) => {
          seen = documents;
          return documents.map((_, index) => ({ index, score: 0.9 }));
        },
      },
    }).query(input);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(2000);
    expect(result.degraded).toEqual([]);
    expect(result.items[0]!.scores.rerank).toBe(0.9);
    // Returned passage content stays complete even though rerank input is clipped.
    expect(result.items[0]!.content).toHaveLength(5000);
  });

  it("calls the onQuery audit hook and never fails retrieval when the hook throws", async () => {
    const events: Array<{ mode: string; count: number }> = [];
    const result = await service({
      onQuery: async ({ output }) => {
        events.push({ mode: output.mode, count: output.items.length });
        throw new Error("audit storage unavailable");
      },
    }).query(input);
    expect(result.items).toEqual([]);
    expect(events).toEqual([{ mode: "semantic", count: 0 }]);
  });

  it("fuses keyword and vector, reranks and returns evidence", async () => {
    let evidenceCalls = 0;
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1), hit(2, 2)],
        vector: async () => [hit(3, 3), hit(1, 1)],
      },
      evidence: {
        byPassages: async ({ passageIds }) => {
          evidenceCalls += 1;
          expect(passageIds).toHaveLength(3);
          return new Map([[1, [{ publicId: "E1", type: "document_passage", page: 1, blockId: "b1" }]]]);
        },
      },
    }).query(input);

    expect(result.degraded).toEqual([]);
    expect(result.items).toHaveLength(3);
    expect(result.items[0]!.scores.rerank).not.toBeNull();
    expect(evidenceCalls).toBe(1);
    const evidenceItem = passageItem(result.items, 1);
    expect(evidenceItem?.evidence).toHaveLength(1);
  });

  it("keeps RRF order and marks rerank_unavailable when rerank fails", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1), hit(2, 2)],
        vector: async () => [],
      },
      reranker: {
        rerank: async () => {
          throw new Error("boom");
        },
      },
    }).query(input);

    expect(result.degraded).toContain("rerank_unavailable");
    expect(passageIds(result.items)).toEqual([1, 2]);
    expect(result.items.every((item) => item.scores.rerank === null)).toBe(true);
  });

  it("skips the vector retriever when pgvector is unavailable", async () => {
    let vectorCalls = 0;
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "pgvector_not_installed" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => {
          vectorCalls += 1;
          return [];
        },
      },
    }).query(input);

    expect(vectorCalls).toBe(0);
    expect(result.degraded).toContain("vector_unavailable");
    expect(result.items).toHaveLength(1);
  });

  it("returns 503 only when every retriever fails", async () => {
    await expect(
      service({
        search: {
          vectorAvailable: async () => ({ enabled: true, reason: "" }),
          keyword: async () => {
            throw new Error("keyword down");
          },
          vector: async () => {
            throw new Error("vector down");
          },
        },
      }).query(input),
    ).rejects.toMatchObject({ status: 503, message: "all_retrievers_failed" });
  });

  it("marks timeout_partial when one retriever fails but the other works", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => {
          throw new Error("vector timeout");
        },
      },
    }).query(input);

    expect(result.degraded).toContain("timeout_partial");
    expect(passageIds(result.items)).toEqual([1]);
  });

  it("falls back to semantic for adaptive and agentic modes", async () => {
    const result = await service().query({ ...input, mode: "adaptive" });
    expect(result.mode).toBe("semantic");
    expect(result.degraded).toContain("mode_fast_fallback");
  });

  it("moves duplicate chunks of one passage out of RRF rank slots", async () => {
    const result = await service({
      reranker: { rerank: async () => null },
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(1, 10, { content: "long passage 10" }),
          hit(2, 10, { content: "long passage 10" }),
          hit(3, 20),
        ],
        vector: async () => [hit(4, 30)],
      },
    }).query(input);

    expect(passageIds(result.items).sort((a, b) => a - b)).toEqual([
      10, 20, 30,
    ]);
    expect(new Set(passageIds(result.items)).size).toBe(3);
  });

  it("swaps vector and keyword weights between semantic and exact modes", async () => {
    const make = (mode: "semantic" | "exact") =>
      service({
        reranker: { rerank: async () => null },
        search: {
          vectorAvailable: async () => ({ enabled: true, reason: "" }),
          keyword: async () => [hit(1, 1)],
          vector: async () => [hit(2, 2)],
        },
      }).query({ ...input, mode });

    const semantic = await make("semantic");
    expect(semantic.mode).toBe("semantic");
    expect(passageIds(semantic.items)).toEqual([2, 1]);

    const exact = await make("exact");
    expect(exact.mode).toBe("exact");
    expect(passageIds(exact.items)).toEqual([1, 2]);
  });

  it("passes candidate limit, threshold and heading path through", async () => {
    let seen: PassageSearchFilter | undefined;
    const result = await service({
      config: { candidateLimit: 50, vectorSimilarityThreshold: 0.42 },
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async (filter) => {
          seen = filter;
          return [hit(1, 1, { headingPath: ["Guide", "Intro"] })];
        },
        vector: async () => [hit(2, 2)],
      },
      reranker: { rerank: async () => null },
    }).query({ ...input, topK: 10 });

    expect(seen).toMatchObject({ limit: 50, minSimilarity: 0.42 });
    const item = passageItem(result.items, 1);
    expect(item?.headingPath).toEqual(["Guide", "Intro"]);
  });

  it("uses configured RRF k and rerank candidate pool", async () => {
    const rerankSizes: number[] = [];
    const result = await service({
      config: { rrfK: 10, rerankCandidates: 2 },
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1), hit(2, 2), hit(3, 3)],
        vector: async () => [],
      },
      reranker: {
        rerank: async ({ documents }) => {
          rerankSizes.push(documents.length);
          return documents.map((_, index) => ({ index, score: 1 - index }));
        },
      },
    }).query({ ...input, topK: 3 });

    expect(rerankSizes).toEqual([2]);
    expect(result.items).toHaveLength(3);
  });

  it("propagates namespace_read_denied when the namespace is not visible", async () => {
    const denied = service({
      acl: {
        filterNamespaces: async () => {
          throw new AppError("permission_denied", 403, "namespace_read_denied");
        },
        canReadDocuments: async () => new Set(),
      },
    });
    await expect(denied.query(input)).rejects.toMatchObject({
      status: 403,
      message: "namespace_read_denied",
    });
  });

  it("drops truncated passages whose document the caller cannot read", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1, { aclTruncated: true }), hit(2, 2)],
        vector: async () => [],
      },
      acl: {
        filterNamespaces: async () => ({
          deniedDocumentIds: [],
        }),
        canReadDocuments: async () => new Set([999]),
      },
    }).query(input);

    expect(passageIds(result.items)).toEqual([2]);
  });

  it("skips evidence lookup when include_evidence is false", async () => {
    let calls = 0;
    await service({
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => [],
      },
      evidence: {
        byPassages: async () => {
          calls += 1;
          return new Map();
        },
      },
    }).query({ ...input, includeEvidence: false });

    expect(calls).toBe(0);
  });

  it("passes the ACL filter into search", async () => {
    let seen: PassageSearchFilter | undefined;
    await service({
      acl: {
        filterNamespaces: async () => ({
          deniedDocumentIds: [4],
        }),
        canReadDocuments: async () => new Set(),
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async (filter) => {
          seen = filter;
          return [];
        },
        vector: async () => [],
      },
    }).query(input);

    expect(seen).toMatchObject({
      orgId: 1,
      namespaceIds: [1],
      deniedDocumentIds: [4],
      subjectIds: [9],
      query: "hello",
      limit: 200,
      minSimilarity: 0.3,
    });
  });

  it("searches only the requested namespace", async () => {
    let seen: PassageSearchFilter | undefined;
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async (filter) => {
          seen = filter;
          return [hit(1, 1, { namespaceId: 1 })];
        },
        vector: async () => [],
      },
    }).query(input);

    expect(seen?.namespaceIds).toEqual([1]);
    expect(result.items.map((item) => item.namespaceId)).toEqual([1]);
  });

  it("merges stored QA answers ahead of passages", async () => {
    const evidenceIds: number[][] = [];
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => [],
      },
      qa: {
        search: async () => [
          {
            publicId: "QA1",
            namespaceId: 1,
            question: "hello?",
            answer: "stored answer",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            score: 0.8,
          },
        ],
      },
      evidence: {
        byPassages: async ({ passageIds }) => {
          evidenceIds.push(passageIds);
          return new Map();
        },
      },
    }).query(input);

    expect(result.items[0]).toMatchObject({
      kind: "qa",
      qaPublicId: "QA1",
      question: "hello?",
      content: "stored answer",
    });
    expect(result.items[0]).not.toHaveProperty("passageId");
    expect(passageItem(result.items, 1)).toBeDefined();
    // QA rows never reach the passage evidence lookup.
    expect(evidenceIds[0]).toEqual([1]);
  });

  it("sends the raw scope question to the QA store instead of the expanded template query", async () => {
    let qaQuery: string | undefined;
    await service({
      expand: {
        expand: async () => "expanded 文档 知识库",
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => [],
      },
      qa: {
        search: async (filter) => {
          qaQuery = filter.query;
          return [];
        },
      },
    }).query({ ...input, query: "hello 文档 知识库", scopeQuery: "hello" });

    expect(qaQuery).toBe("hello");
  });

  it("keeps QA hits ahead of reranked passages and does not rerank short QA answers", async () => {
    let rerankDocuments: string[] = [];
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1, { content: "a long passage about hello" })],
        vector: async () => [],
      },
      qa: {
        search: async () => [
          {
            publicId: "QA1",
            namespaceId: 1,
            question: "hello?",
            answer: "stored answer",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            score: 1,
          },
        ],
      },
      reranker: {
        rerank: async ({ documents }) => {
          rerankDocuments = documents;
          return documents.map((_, index) => ({ index, score: 0.99 - index * 0.1 }));
        },
      },
    }).query(input);

    expect(result.items[0]).toMatchObject({ kind: "qa", qaPublicId: "QA1" });
    expect(result.items.some((item) => item.kind === "passage")).toBe(true);
    expect(rerankDocuments).toHaveLength(1);
    expect(rerankDocuments[0]).toContain("a long passage about hello");
  });

  it("preserves QA source location metadata on retrieval items", async () => {
    const result = await service({
      qa: {
        search: async () => [
          {
            publicId: "QA1",
            namespaceId: 1,
            question: "hello?",
            answer: "stored answer",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            score: 1,
            sourceDocumentPublicId: "doc1",
            sourceSheetPublicId: "sheet1",
            sourceRow: 5,
          },
        ],
      },
    }).query(input);
    expect(result.items[0]).toMatchObject({
      kind: "qa",
      qaPublicId: "QA1",
      sourceDocumentPublicId: "doc1",
      sourceSheetPublicId: "sheet1",
      sourceRow: 5,
    });
  });

  it("expands using the requested namespace", async () => {
    const calls: Array<{ orgId: number; namespaceId: number; query: string }> = [];
    const expand = {
      expand: async (input: { orgId: number; namespaceId: number; query: string }) => {
        calls.push(input);
        return "expanded";
      },
    };

    const single = await service({
      expand,
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1, { namespaceId: 11 })],
        vector: async () => [],
      },
    }).query({ ...input, namespaceId: 11 });
    expect(calls).toEqual([{ orgId: 1, namespaceId: 11, query: "hello" }]);
    expect(single.items[0]!.namespaceId).toBe(11);
  });

  it("keeps passage results when the QA store fails", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => [],
      },
      qa: {
        search: async () => {
          throw new Error("qa down");
        },
      },
    }).query(input);

    expect(result.degraded).toContain("qa_unavailable");
    expect(passageIds(result.items)).toEqual([1]);
  });

  it("skips lexicon expansion when retrieval.lexicon is disabled", async () => {
    let expandCalls = 0;
    let searchQuery: string | undefined;
    const expand = {
      expand: async () => {
        expandCalls += 1;
        return "expanded";
      },
    };
    const result = await service({
      expand,
      gate: pluginGate(["1:retrieval.lexicon"]),
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async (filter) => {
          searchQuery = filter.query;
          return [hit(1, 1)];
        },
        vector: async () => [],
      },
    }).query(input);

    expect(expandCalls).toBe(0);
    expect(searchQuery).toBe("hello");
    expect(passageIds(result.items)).toEqual([1]);

    const enabled = await service({
      expand,
      gate: pluginGate(),
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async (filter) => {
          searchQuery = filter.query;
          return [];
        },
        vector: async () => [],
      },
    }).query(input);
    expect(expandCalls).toBe(1);
    expect(searchQuery).toBe("expanded");
    expect(enabled.items).toEqual([]);
  });

  it("uses ES keyword retrieval when retriever.es is enabled", async () => {
    let esCalls = 0;
    let pgCalls = 0;
    const result = await service({
      esSearch: {
        keyword: async () => {
          esCalls += 1;
          return [hit(1, 1)];
        },
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => {
          pgCalls += 1;
          return [];
        },
        vector: async () => [],
      },
    }).query(input);

    expect(esCalls).toBe(1);
    expect(pgCalls).toBe(0);
    expect(passageIds(result.items)).toEqual([1]);
    expect(result.degraded).not.toContain("es_unavailable");
  });

  it("marks es_unavailable and falls back to PG keyword when ES fails", async () => {
    let pgCalls = 0;
    const result = await service({
      esSearch: {
        keyword: async () => {
          throw new Error("es down");
        },
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => {
          pgCalls += 1;
          return [hit(1, 1)];
        },
        vector: async () => [],
      },
      reranker: { rerank: async () => null },
    }).query(input);

    expect(pgCalls).toBe(1);
    expect(result.degraded).toContain("es_unavailable");
    expect(passageIds(result.items)).toEqual([1]);
  });

  it("keeps PG keyword when retriever.es is disabled for the namespace", async () => {
    let esCalls = 0;
    const result = await service({
      gate: pluginGate(["1:retriever.es"]),
      esSearch: {
        keyword: async () => {
          esCalls += 1;
          return [hit(99, 99)];
        },
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => [],
      },
    }).query(input);

    expect(esCalls).toBe(0);
    expect(passageIds(result.items)).toEqual([1]);
    expect(result.degraded).not.toContain("es_unavailable");
  });

  it("fails closed for lexicon expansion when the gate errors", async () => {
    let expandCalls = 0;
    let searchQuery: string | undefined;
    await service({
      expand: {
        expand: async () => {
          expandCalls += 1;
          return "expanded";
        },
      },
      gate: pluginGate([], true),
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async (filter) => {
          searchQuery = filter.query;
          return [];
        },
        vector: async () => [],
      },
    }).query(input);

    expect(expandCalls).toBe(0);
    expect(searchQuery).toBe("hello");
  });

  it("retrieves QA for a namespace with document.qa enabled", async () => {
    let qaNamespaces: number[] | undefined;
    const qaHit = {
      publicId: "QA1",
      namespaceId: 2,
      question: "hello?",
      answer: "stored answer",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      score: 0.8,
    };
    const result = await service({
      gate: pluginGate(["1:document.qa"]),
      qa: {
        search: async ({ namespaceIds }) => {
          qaNamespaces = namespaceIds;
          return [qaHit];
        },
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [],
        vector: async () => [],
      },
    }).query({ ...input, namespaceId: 2 });

    expect(qaNamespaces).toEqual([2]);
    expect(publicIds(result.items)).toEqual(["QA1"]);
  });

  it("does not call the QA store when document.qa is disabled everywhere", async () => {
    let qaCalls = 0;
    const result = await service({
      gate: pluginGate(["1:document.qa"]),
      qa: {
        search: async () => {
          qaCalls += 1;
          return [];
        },
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1)],
        vector: async () => [],
      },
    }).query(input);

    expect(qaCalls).toBe(0);
    expect(passageIds(result.items)).toEqual([1]);
  });

  it("falls back to unscoped candidates when the named part is absent", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(1, 1, {
            documentTitle: "钻机技术协议.docx",
            headingPath: ["一、概述"],
            content: "概述内容",
          }),
          hit(2, 2, {
            documentTitle: "钻机技术协议.docx",
            headingPath: ["二、技术要求"],
            content: "技术要求内容",
          }),
        ],
        vector: async () => [],
      },
    }).query({ ...input, query: "第一部分讲了什么" });
    expect(passageIds(result.items)).toEqual([1, 2]);
  });

  it("matches part headings inlined into v3 passage content", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(1, 1, {
            headingPath: ["第二部分钻机主要部件技术性能及结构"],
            content: "第二部分 动力猫道基本参数",
          }),
          hit(2, 2, {
            headingPath: [],
            content: "第一部分 总则 本协议适用范围",
          }),
        ],
        vector: async () => [],
      },
    }).query({ ...input, query: "第一部分 总则" });
    expect(passageIds(result.items)).toEqual([2]);
  });

  it("accepts multiple part references and narrows a title phrase after stripping question tails", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(1, 1, { headingPath: ["第一部分 A"], content: "A 内容" }),
          hit(2, 2, { headingPath: ["第二部分 B"], content: "B 内容" }),
          hit(3, 3, { headingPath: ["第三部分 C"], content: "C 内容" }),
        ],
        vector: async () => [],
      },
    }).query({ ...input, query: "第一部分和第三部分有什么区别" });
    expect(passageIds(result.items)).toEqual([1, 3]);

    const shortHeading = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(4, 4, { headingPath: ["第一部分 A"], content: "A 内容" }),
          hit(5, 5, { headingPath: ["第一部分 B"], content: "B 内容" }),
        ],
        vector: async () => [],
      },
    }).query({ ...input, query: "第一部分 A 讲了什么" });
    expect(passageIds(shortHeading.items).sort()).toEqual([4]);

    const narrowed = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(6, 6, { headingPath: ["第一部分 总则"], content: "总则内容" }),
          hit(7, 7, { headingPath: ["第一部分 附则"], content: "附则内容" }),
        ],
        vector: async () => [],
      },
    }).query({ ...input, query: "第一部分 总则 讲了什么" });
    expect(passageIds(narrowed.items)).toEqual([6]);

    const withTemplateKeywords = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(8, 8, { headingPath: ["第一部分 总则"], content: "总则内容" }),
          hit(9, 9, { headingPath: ["第一部分 附则"], content: "附则内容" }),
        ],
        vector: async () => [],
      },
    }).query({
      ...input,
      query: "第一部分 总则 讲了什么 文档 知识库",
      scopeQuery: "第一部分 总则 讲了什么",
    });
    expect(passageIds(withTemplateKeywords.items)).toEqual([8]);

    const phraseScoped = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(10, 10, { headingPath: ["第一部分 总则"], content: "总则内容" }),
          hit(11, 11, { headingPath: ["第一部分 其他"], content: "其他内容" }),
        ],
        vector: async () => [],
      },
    }).query({ ...input, query: "第一部分 总则 讲了什么 文档 知识库" });
    expect(passageIds(phraseScoped.items)).toEqual([10]);
  });

  it("keeps QA hits when scoping passage candidates to a named part", async () => {
    const result = await service({
      qa: {
        search: async () => [
          {
            publicId: "QA1",
            namespaceId: 1,
            question: "第一部分 总则 是什么",
            answer: "标准问答对答案",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            score: 0.9,
          },
        ],
      },
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          hit(1, 1, { headingPath: ["第一部分 总则"], content: "总则内容" }),
          hit(2, 2, { headingPath: ["第二部分 技术要求"], content: "技术要求内容" }),
        ],
        vector: async () => [],
      },
    }).query({ ...input, query: "第一部分 总则 讲了什么 文档 知识库" });

    expect(publicIds(result.items).sort()).toEqual(["P1", "QA1"]);
    expect(result.items.some((item) => item.kind === "qa")).toBe(true);
  });

  it("keeps matched QA pairs when an explicit part scope is present", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [
          hit(8, 8, { headingPath: ["第一部分 总则"], content: "总则内容" }),
          hit(9, 9, { headingPath: ["第一部分 附则"], content: "附则内容" }),
        ],
        vector: async () => [],
      },
      qa: {
        search: async () => [
          {
            publicId: "QA1",
            namespaceId: 1,
            question: "第一部分 总则是什么",
            answer: "标准问答对答案",
            createdAt: new Date("2026-01-01T00:00:00.000Z"),
            score: 0.8,
          },
        ],
      },
    }).query({ ...input, query: "第一部分 总则是什么" });
    expect(result.items.some((item) => item.kind === "qa")).toBe(true);
    expect(passageIds(result.items)).toContain(8);
    expect(passageIds(result.items)).not.toContain(9);
  });
});
