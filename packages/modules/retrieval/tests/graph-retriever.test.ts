import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import {
  internalRetrievalQuerySchema,
  retrievalQuerySchema,
} from "@corekg/contracts";
import type { GraphSearchHit } from "@corekg/semantic";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { PassageHit } from "@corekg/passage";
import { GraphRetriever } from "../src/application/graph-retriever.js";
import {
  classifyIntent,
  DEFAULT_INTENT_WEIGHTS,
  mergeIntentWeights,
} from "../src/application/intent-weights.js";
import { RetrievalService } from "../src/application/retrieval-service.js";
import type { GraphRetrieverPort } from "../src/application/ports.js";
import type { RetrievalServiceDeps } from "../src/application/ports.js";
import { resolveRetrievalConfig } from "../src/domain/retrieval-config.js";
import { fuseRankings } from "../src/domain/rrf.js";
import type { GraphRetrievalItem, RetrievalOutput } from "../src/domain/retrieval.js";
import { registerRetrievalRoutes } from "../src/interfaces/retrieval.routes.js";

const srcDir = join(import.meta.dirname, "../src");

function graphHit(overrides: Partial<GraphSearchHit> & Pick<GraphSearchHit, "kind" | "publicId">): GraphSearchHit {
  return {
    title: `${overrides.kind} title`,
    content: `${overrides.kind} content`,
    score: 0.9,
    evidence: [],
    ...overrides,
  };
}

function fakeGate(disabled = false, fail = false): NamespacePluginGate {
  return {
    isEnabled: async () => {
      if (fail) throw new Error("gate unavailable");
      return !disabled;
    },
    isAnyEnabled: async () => !disabled,
    requireEnabled: async () => undefined,
  };
}

function fakeAuthority() {
  const issued: Array<{
    caller: { orgId: number; userId: number; apiKeyId?: number };
    namespaceId: number;
    resourceTypes: readonly string[];
  }> = [];
  const ctx = { marker: "issued-context" } as unknown as AuthorizedGraphReadContext;
  const authority = {
    issue: async (input: (typeof issued)[number]) => {
      issued.push(input);
      return ctx;
    },
  } as unknown as GraphReadContextAuthority;
  return { authority, issued, ctx };
}

const retrieverInput = {
  orgId: 1,
  namespaceId: 2,
  query: "hello",
  aclSubject: { type: "user" as const, id: 9 },
  limit: 20,
};

describe("GraphRetriever architecture", () => {
  it("imports only types from the semantic public entry, never infrastructure", () => {
    const source = readFileSync(join(srcDir, "application/graph-retriever.ts"), "utf8");
    expect(source).toMatch(/import type \{[^}]*\} from "@corekg\/semantic";/);
    expect(source).not.toMatch(/from "@corekg\/semantic\//);
    expect(source).not.toMatch(/import\s+(?!type\b)[^;]*from "@corekg\/semantic"/);
    expect(source).not.toContain("infrastructure");
    expect(source).not.toContain("graph_search_vectors");
  });
});

describe("GraphRetriever", () => {
  it("issues a branded context from the shared authority and calls the port in hybrid mode", async () => {
    const { authority, issued, ctx } = fakeAuthority();
    const calls: Array<{ params: unknown; auth: unknown }> = [];
    const hit = graphHit({ kind: "fact", publicId: "F1" });
    const port = {
      search: async (params: unknown, auth: unknown) => {
        calls.push({ params, auth });
        return { hits: [hit], nextCursor: null, degraded: [] };
      },
    };
    const retriever = new GraphRetriever({ port, authority, gate: fakeGate() });
    const result = await retriever.search(retrieverInput);
    expect(result).toEqual({ hits: [hit], degraded: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.auth).toBe(ctx);
    expect(calls[0]!.params).toMatchObject({
      query: "hello",
      mode: "hybrid",
      kinds: ["entity", "relation", "fact", "event"],
      limit: 20,
    });
    expect(issued).toHaveLength(1);
    expect(issued[0]!.namespaceId).toBe(2);
    expect(issued[0]!.caller).toMatchObject({ orgId: 1, userId: 9 });
    expect(issued[0]!.resourceTypes).toEqual(
      expect.arrayContaining(["space", "entity", "relation", "fact", "document", "passage", "evidence"]),
    );
    expect(issued[0]!.resourceTypes).not.toContain("event");
  });

  it("authorizes api-key subjects as the key itself", async () => {
    const { authority, issued } = fakeAuthority();
    const port = { search: async () => ({ hits: [], nextCursor: null, degraded: [] }) };
    const retriever = new GraphRetriever({ port, authority, gate: fakeGate() });
    await retriever.search({ ...retrieverInput, aclSubject: { type: "api_key", id: 5 } });
    expect(issued[0]!.caller).toMatchObject({ orgId: 1, apiKeyId: 5 });
  });

  it("passes requested kinds through to the port", async () => {
    const { authority } = fakeAuthority();
    const seen: unknown[] = [];
    const port = {
      search: async (params: unknown) => {
        seen.push(params);
        return { hits: [], nextCursor: null, degraded: [] };
      },
    };
    const retriever = new GraphRetriever({ port, authority, gate: fakeGate() });
    await retriever.search({ ...retrieverInput, kinds: ["fact"] });
    expect(seen[0]).toMatchObject({ kinds: ["fact"] });
  });

  it("returns skipped when the gate disables semantic.graph", async () => {
    const { authority, issued } = fakeAuthority();
    let called = false;
    const port = {
      search: async () => {
        called = true;
        return { hits: [], nextCursor: null, degraded: [] };
      },
    };
    const retriever = new GraphRetriever({ port, authority, gate: fakeGate(true) });
    expect(await retriever.search(retrieverInput)).toEqual({ skipped: true });
    expect(called).toBe(false);
    expect(issued).toEqual([]);
  });

  it("never throws: gate, issue and port failures all degrade to unavailable", async () => {
    const { authority } = fakeAuthority();
    const okPort = { search: async () => ({ hits: [], nextCursor: null, degraded: [] }) };
    expect(
      await new GraphRetriever({ port: okPort, authority, gate: fakeGate(false, true) }).search(retrieverInput),
    ).toEqual({ unavailable: true });

    const denying = {
      issue: async () => {
        throw new AppError("forbidden", 403, "denied");
      },
    } as unknown as GraphReadContextAuthority;
    expect(
      await new GraphRetriever({ port: okPort, authority: denying, gate: fakeGate() }).search(retrieverInput),
    ).toEqual({ unavailable: true });

    const brokenPort = {
      search: async () => {
        throw new Error("boom");
      },
    };
    expect(
      await new GraphRetriever({ port: brokenPort, authority, gate: fakeGate() }).search(retrieverInput),
    ).toEqual({ unavailable: true });
  });
});

describe("intent classification and weights", () => {
  it("classifies exact-fact questions before explanatory ones", () => {
    expect(classifyIntent("公司的法定代表人是谁")).toBe("exact_fact");
    expect(classifyIntent("who is the CEO")).toBe("exact_fact");
    expect(classifyIntent("how many employees does it have")).toBe("exact_fact");
    expect(classifyIntent("when was it founded")).toBe("exact_fact");
    expect(classifyIntent("为什么天空是蓝的")).toBe("explanatory");
    expect(classifyIntent("explain the process")).toBe("explanatory");
    expect(classifyIntent("how does it work")).toBe("explanatory");
    expect(classifyIntent("钻机技术协议")).toBe("general");
    expect(classifyIntent("hello")).toBe("general");
  });

  it("exposes the plan default weight table", () => {
    expect(DEFAULT_INTENT_WEIGHTS.exact_fact).toEqual({
      fact: 1.6, relation: 1.3, entity: 0.9, event: 0.7, docSemantic: 0.7, docKeyword: 0.5,
    });
    expect(DEFAULT_INTENT_WEIGHTS.explanatory).toEqual({
      fact: 1.0, relation: 1.2, entity: 0.9, event: 0.9, docSemantic: 1.2, docKeyword: 1.0,
    });
    expect(DEFAULT_INTENT_WEIGHTS.general).toEqual({
      fact: 1.0, relation: 1.0, entity: 1.0, event: 1.0, docSemantic: 1.0, docKeyword: 1.0,
    });
  });

  it("deep-merges partial overrides without dropping sibling keys", () => {
    const merged = mergeIntentWeights(DEFAULT_INTENT_WEIGHTS, {
      exact_fact: { fact: 2.5 },
    });
    expect(merged.exact_fact.fact).toBe(2.5);
    expect(merged.exact_fact.relation).toBe(1.3);
    expect(merged.general.fact).toBe(1.0);
    expect(mergeIntentWeights(DEFAULT_INTENT_WEIGHTS, undefined)).toEqual(DEFAULT_INTENT_WEIGHTS);
  });

  it("resolves rrfGraphWeight and intent weights from env, ignoring invalid values", () => {
    expect(resolveRetrievalConfig({}).rrfGraphWeight).toBe(0.5);
    expect(resolveRetrievalConfig({ RRF_GRAPH_WEIGHT: "0.8" }).rrfGraphWeight).toBe(0.8);
    expect(resolveRetrievalConfig({ RRF_GRAPH_WEIGHT: "-1" }).rrfGraphWeight).toBe(0.5);
    expect(resolveRetrievalConfig({ RRF_GRAPH_WEIGHT: "abc" }).rrfGraphWeight).toBe(0.5);
    const configured = resolveRetrievalConfig({
      GRAPH_INTENT_WEIGHTS_JSON: JSON.stringify({ exact_fact: { fact: 3 } }),
    });
    expect(configured.intentWeights.exact_fact.fact).toBe(3);
    expect(configured.intentWeights.exact_fact.relation).toBe(1.3);
    const invalid = resolveRetrievalConfig({ GRAPH_INTENT_WEIGHTS_JSON: "{not json" });
    expect(invalid.intentWeights).toEqual(DEFAULT_INTENT_WEIGHTS);
  });
});

describe("generic RRF", () => {
  it("fuses string keys with the same reciprocal-rank math", () => {
    const fused = fuseRankings([
      ["g:fact:F1", "g:entity:E1"],
      ["g:entity:E1"],
    ], { k: 60, weights: [0.8, 0.5] });
    expect(fused[0]).toEqual({ id: "g:entity:E1", score: 0.8 / 62 + 0.5 / 61, bestRank: 1 });
    expect(fused[1]).toEqual({ id: "g:fact:F1", score: 0.8 / 61, bestRank: 1 });
  });

  it("keeps numeric behavior unchanged", () => {
    expect(fuseRankings([[10, 20], [20, 30]])[0]).toEqual({
      id: 20, score: 1 / 62 + 1 / 61, bestRank: 1,
    });
  });
});

const passageHit = (passageId: number, overrides: Partial<PassageHit> = {}): PassageHit => ({
  chunkId: passageId,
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

function fakeGraph(
  result: Awaited<ReturnType<GraphRetrieverPort["search"]>>,
  seen: Array<Parameters<GraphRetrieverPort["search"]>[0]> = [],
): GraphRetrieverPort {
  return {
    search: async (input) => {
      seen.push(input);
      return result;
    },
  };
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
      filterNamespaces: async () => ({ deniedDocumentIds: [] }),
      canReadDocuments: async () => new Set<number>(),
    },
    embedder: { embed: async () => ({ profileId: 7, vector: [0.1, 0.2] }) },
    reranker: {
      rerank: async ({ documents }) => documents.map((_, index) => ({ index, score: 0.5 })),
    },
    evidence: { byPassages: async () => new Map() },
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

describe("RetrievalService graph integration", () => {
  it("fuses graph hits with passages and maps evidence without content", async () => {
    const seen: Array<Parameters<GraphRetrieverPort["search"]>[0]> = [];
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [passageHit(1)],
        vector: async () => [],
      },
      graph: fakeGraph(
        {
          hits: [
            graphHit({
              kind: "fact",
              publicId: "F1",
              title: "法定代表人",
              content: "Alice 是法定代表人",
              evidence: [
                { publicId: "E1", type: "document_passage", page: 2, blockId: "b1", content: "secret summary" },
              ],
            }),
          ],
          degraded: [],
        },
        seen,
      ),
    }).query({ ...input, query: "公司的法定代表人是谁" });

    expect(seen[0]).toMatchObject({
      orgId: 1,
      namespaceId: 1,
      query: "公司的法定代表人是谁",
      aclSubject: { type: "user", id: 9 },
      kinds: ["entity", "relation", "fact", "event"],
    });
    expect(result.degraded).toEqual([]);
    const fact = result.items.find(
      (item): item is GraphRetrievalItem => item.kind === "fact",
    );
    expect(fact).toMatchObject({
      kind: "fact",
      publicId: "F1",
      namespaceId: 1,
      title: "法定代表人",
      content: "Alice 是法定代表人",
    });
    expect(fact!.evidence).toEqual([
      { publicId: "E1", type: "document_passage", page: 2, blockId: "b1" },
    ]);
    expect(fact!.scores.recall).toBeGreaterThan(0);
    // exact_fact intent: fact list weight 0.5*1.6 beats keyword 0.3*0.5.
    expect(result.items[0]!.kind).toBe("fact");
  });

  it("orders general-intent graph kinds entity before fact on equal fused scores", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [passageHit(1)],
        vector: async () => [],
      },
      graph: fakeGraph({
        hits: [
          graphHit({ kind: "fact", publicId: "F1" }),
          graphHit({ kind: "entity", publicId: "E1" }),
        ],
        degraded: [],
      }),
    }).query(input);
    expect(result.items.map((item) => item.kind)).toEqual(["entity", "fact", "passage"]);
  });

  it("honors rrfGraphWeight overrides", async () => {
    const result = await service({
      config: { rrfGraphWeight: 0 },
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [passageHit(1)],
        vector: async () => [],
      },
      graph: fakeGraph({ hits: [graphHit({ kind: "fact", publicId: "F1" })], degraded: [] }),
    }).query(input);
    expect(result.items[0]!.kind).toBe("passage");
    expect(result.items.at(-1)!.kind).toBe("fact");
  });

  it("knowledge_types without document skips passage/QA retrievers entirely", async () => {
    let keywordCalls = 0;
    let vectorCalls = 0;
    let qaCalls = 0;
    let embedCalls = 0;
    const seen: Array<Parameters<GraphRetrieverPort["search"]>[0]> = [];
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => {
          keywordCalls += 1;
          return [passageHit(1)];
        },
        vector: async () => {
          vectorCalls += 1;
          return [];
        },
      },
      qa: {
        search: async () => {
          qaCalls += 1;
          return [];
        },
      },
      embedder: {
        embed: async () => {
          embedCalls += 1;
          return { profileId: 7, vector: [0.1, 0.2] };
        },
      },
      graph: fakeGraph({ hits: [graphHit({ kind: "entity", publicId: "E1" })], degraded: [] }, seen),
    }).query({ ...input, knowledgeTypes: ["entity"] });
    expect(keywordCalls).toBe(0);
    expect(vectorCalls).toBe(0);
    expect(qaCalls).toBe(0);
    expect(embedCalls).toBe(0);
    expect(seen[0]!.kinds).toEqual(["entity"]);
    expect(result.items.map((item) => item.kind)).toEqual(["entity"]);
  });

  it("knowledge_types document-only skips the graph retriever", async () => {
    let graphCalls = 0;
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [passageHit(1)],
        vector: async () => [],
      },
      graph: {
        search: async () => {
          graphCalls += 1;
          return { hits: [], degraded: [] };
        },
      },
    }).query({ ...input, knowledgeTypes: ["document"] });
    expect(graphCalls).toBe(0);
    expect(result.items.map((item) => item.kind)).toEqual(["passage"]);
  });

  it("graph failure degrades to graph_unavailable without touching documents", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [passageHit(1)],
        vector: async () => [],
      },
      graph: fakeGraph({ unavailable: true }),
    }).query(input);
    expect(result.degraded).toContain("graph_unavailable");
    expect(result.degraded).not.toContain("timeout_partial");
    expect(result.items.map((item) => item.kind)).toEqual(["passage"]);
  });

  it("a disabled graph gate marks graph_unavailable", async () => {
    const result = await service({
      graph: fakeGraph({ skipped: true }),
    }).query(input);
    expect(result.degraded).toContain("graph_unavailable");
  });

  it("maps port degradations: stale passes through, embedding failures become vector_unavailable", async () => {
    const result = await service({
      graph: fakeGraph({ hits: [], degraded: ["index_stale_fallback", "embedding_failed"] }),
    }).query(input);
    expect(result.degraded).toContain("index_stale_fallback");
    expect(result.degraded).toContain("vector_unavailable");
    expect(result.degraded).not.toContain("embedding_failed");
  });

  it("returns 200 with graph hits when every passage retriever fails", async () => {
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => {
          throw new Error("keyword down");
        },
        vector: async () => {
          throw new Error("vector down");
        },
      },
      graph: fakeGraph({ hits: [graphHit({ kind: "fact", publicId: "F1" })], degraded: [] }),
    }).query(input);
    expect(result.items.map((item) => item.kind)).toEqual(["fact"]);
    expect(result.degraded).toContain("timeout_partial");
    expect(result.degraded).not.toContain("graph_unavailable");
  });

  it("still throws 503 when passages all fail and the graph has nothing", async () => {
    const failing = {
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => {
          throw new Error("keyword down");
        },
        vector: async () => {
          throw new Error("vector down");
        },
      },
    };
    await expect(service({ ...failing, graph: fakeGraph({ unavailable: true }) }).query(input)).rejects.toMatchObject({
      status: 503,
      code: "retrievers_unavailable",
    });
    await expect(service(failing).query(input)).rejects.toMatchObject({ status: 503 });
  });

  it("graph-only queries succeed without any passage retriever", async () => {
    const result = await service({
      graph: fakeGraph({ hits: [graphHit({ kind: "event", publicId: "V1" })], degraded: [] }),
    }).query({ ...input, knowledgeTypes: ["event"] });
    expect(result.items.map((item) => item.kind)).toEqual(["event"]);
    expect(result.degraded).toEqual([]);
  });

  it("keeps graph items under part-number query scoping and sends them to the reranker", async () => {
    const rerankDocs: string[] = [];
    const result = await service({
      search: {
        vectorAvailable: async () => ({ enabled: true, reason: "" }),
        keyword: async () => [
          passageHit(2, {
            documentTitle: "钻机技术协议.docx",
            headingPath: ["第二部分钻机主要部件技术性能及结构", "动力猫道（用户自备）"],
            content: "第二部分钻机主要部件技术性能及结构 动力猫道 基本参数",
          }),
        ],
        vector: async () => [],
      },
      reranker: {
        rerank: async ({ documents }) => {
          rerankDocs.push(...documents);
          return documents.map((_, index) => ({ index, score: 0.5 }));
        },
      },
      graph: fakeGraph({ hits: [graphHit({ kind: "fact", publicId: "F1", title: "钻机事实", content: "事实内容" })], degraded: [] }),
    }).query({ ...input, query: "钻机技术协议第二部分内容是什么" });
    expect(result.items.some((item) => item.kind === "fact")).toBe(true);
    expect(rerankDocs.some((doc) => doc.includes("钻机事实"))).toBe(true);
  });
});

describe("retrieval contracts and route serialization for graph items", () => {
  it("accepts knowledge_types on both request schemas and rejects unknown types", () => {
    expect(
      retrievalQuerySchema.safeParse({
        namespace_id: "S1", query: "x", knowledge_types: ["document", "fact"],
      }).success,
    ).toBe(true);
    expect(
      internalRetrievalQuerySchema.safeParse({
        org_id: 1, namespace_id: 10, subject_type: "user", subject_id: 2, query: "x",
        knowledge_types: ["entity"],
      }).success,
    ).toBe(true);
    expect(
      retrievalQuerySchema.safeParse({
        namespace_id: "S1", query: "x", knowledge_types: ["bogus"],
      }).success,
    ).toBe(false);
  });

  const graphOutput = (): RetrievalOutput => ({
    mode: "semantic",
    degraded: [],
    tookMs: 5,
    items: [
      {
        kind: "fact",
        publicId: "F1",
        namespaceId: 10,
        title: "法定代表人",
        content: "Alice 是法定代表人",
        scores: { recall: 0.02, rerank: 0.8, final: 0.8 },
        evidence: [{ publicId: "E1", type: "document_passage", page: 2, blockId: "b1" }],
      },
    ],
  });

  function appWith(captured: unknown[] = []) {
    const app = createServer({
      service: "retrieval-graph-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerRetrievalRoutes(app, {
      service: {
        query: async (request: unknown) => {
          captured.push(request);
          return graphOutput();
        },
      } as unknown as RetrievalService,
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => ({ kind: "user", userId: 2, orgId: 1 }),
      },
      spaces: {
        resolve: async (_orgId: number, publicIds: string[]) => publicIds.map(() => 10),
        publicIds: async () => new Map([[10, "Ns10"]]),
      },
      token: "test-internal-token",
    });
    return app;
  }

  it("serializes graph items with public namespace ids and no evidence content", async () => {
    const captured: unknown[] = [];
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/retrieval/query",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "S1", query: "x", knowledge_types: ["fact"] },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({
      kind: "fact",
      public_id: "F1",
      namespace_id: "Ns10",
      title: "法定代表人",
      content: "Alice 是法定代表人",
      scores: { recall: 0.02, rerank: 0.8, final: 0.8 },
      evidence: [{ public_id: "E1", type: "document_passage", page: 2, block_id: "b1" }],
    });
    expect(body.items[0]!.evidence).not.toHaveProperty("content");
    expect(captured[0]).toMatchObject({ knowledgeTypes: ["fact"] });
    await app.close();
  });

  it("serializes graph items with numeric namespace ids internally", async () => {
    const captured: unknown[] = [];
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/internal/v3/retrieval/query",
      headers: { "x-internal-token": "test-internal-token" },
      payload: {
        org_id: 1, namespace_id: 10, subject_type: "user", subject_id: 2, query: "x",
        knowledge_types: ["entity", "fact"],
      },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { items: Array<Record<string, unknown>> };
    expect(body.items[0]).toMatchObject({ kind: "fact", public_id: "F1", namespace_id: 10 });
    expect(captured[0]).toMatchObject({ knowledgeTypes: ["entity", "fact"] });
    await app.close();
  });
});
