import { describe, expect, it } from "vitest";
import { AppError, type NamespacePluginGate } from "@corekg/framework";
import type { PassageHit, PassageSearchFilter } from "@corekg/passage";
import { RetrievalService } from "../src/application/retrieval-service.js";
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
  pageStart: null,
  pageEnd: null,
  blockRefs: [],
  aclTruncated: false,
  score: 1,
  ...overrides,
});

function service(overrides: Partial<RetrievalServiceDeps> = {}): RetrievalService {
  const deps: RetrievalServiceDeps = {
    search: {
      vectorAvailable: async () => ({ enabled: true, reason: "" }),
      keyword: async () => [],
      vector: async () => [],
    },
    qa: { search: async () => [] },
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
    ...overrides,
  };
  return new RetrievalService(deps);
}

const input = {
  orgId: 1,
  namespaceIds: [1],
  query: "hello",
  aclSubject: { type: "user" as const, id: 9 },
};

describe("RetrievalService", () => {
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
    expect(result.items.find((item) => item.passageId === 1)!.evidence).toHaveLength(1);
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
    expect(result.items.map((item) => item.passageId)).toEqual([1, 2]);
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
    expect(result.items.map((item) => item.passageId)).toEqual([1]);
  });

  it("falls back to fast for adaptive and agentic modes", async () => {
    const result = await service().query({ ...input, mode: "adaptive" });
    expect(result.mode).toBe("fast");
    expect(result.degraded).toContain("mode_fast_fallback");
  });

  it("marks skipped_spaces and returns empty when nothing is visible", async () => {
    const result = await service({
      acl: {
        filterNamespaces: async ({ namespaceIds }) => ({
          allowedNamespaceIds: [],
          skippedNamespaceIds: namespaceIds,
          deniedDocumentIds: [],
        }),
        canReadDocuments: async () => new Set(),
      },
    }).query(input);

    expect(result.degraded).toContain("skipped_spaces");
    expect(result.items).toEqual([]);
  });

  it("drops truncated passages whose document the caller cannot read", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [hit(1, 1, { aclTruncated: true }), hit(2, 2)],
        vector: async () => [],
      },
      acl: {
        filterNamespaces: async ({ namespaceIds }) => ({
          allowedNamespaceIds: namespaceIds,
          skippedNamespaceIds: [],
          deniedDocumentIds: [],
        }),
        canReadDocuments: async () => new Set([999]),
      },
    }).query(input);

    expect(result.items.map((item) => item.passageId)).toEqual([2]);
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
        filterNamespaces: async ({ namespaceIds }) => ({
          allowedNamespaceIds: namespaceIds,
          skippedNamespaceIds: [],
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
    });
  });

  it("searches only allowed namespaces and reports skipped ones", async () => {
    let seen: PassageSearchFilter | undefined;
    const result = await service({
      acl: {
        filterNamespaces: async () => ({
          allowedNamespaceIds: [1],
          skippedNamespaceIds: [2],
          deniedDocumentIds: [],
        }),
        canReadDocuments: async () => new Set(),
      },
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async (filter) => {
          seen = filter;
          return filter.namespaceIds?.includes(1)
            ? [hit(1, 1, { namespaceId: 1 })]
            : [];
        },
        vector: async () => [],
      },
    }).query({ ...input, namespaceIds: [1, 2] });

    expect(seen?.namespaceIds).toEqual([1]);
    expect(result.degraded).toContain("skipped_spaces");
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
      passagePublicId: "QA1",
      contentType: "qa",
      content: "stored answer",
      evidence: [],
    });
    expect(result.items[1]!.passageId).toBe(1);
    // QA rows never reach the passage evidence lookup.
    expect(evidenceIds[0]).toEqual([1]);
  });

  it("expands only when exactly one namespace is selected", async () => {
    const calls: Array<{ orgId: number; namespaceId: number; query: string }> = [];
    const expand = {
      expand: async (input: { orgId: number; namespaceId: number; query: string }) => {
        calls.push(input);
        return "expanded";
      },
    };

    const multi = await service({ expand }).query({ ...input, namespaceIds: [11, 12] });
    expect(calls).toEqual([]);
    expect(multi.items).toHaveLength(0);

    const single = await service({
      expand,
      search: {
        vectorAvailable: async () => ({ enabled: false, reason: "" }),
        keyword: async () => [hit(1, 1, { namespaceId: 11 })],
        vector: async () => [],
      },
    }).query({ ...input, namespaceIds: [11] });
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
    expect(result.items.map((item) => item.passageId)).toEqual([1]);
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
    expect(result.items.map((item) => item.passageId)).toEqual([1]);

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

  it("skips QA retrieval for namespaces with document.qa disabled", async () => {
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
    }).query({ ...input, namespaceIds: [1, 2] });

    expect(qaNamespaces).toEqual([2]);
    expect(result.items.map((item) => item.passagePublicId)).toEqual(["QA1"]);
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
    expect(result.items.map((item) => item.passageId)).toEqual([1]);
  });
});
