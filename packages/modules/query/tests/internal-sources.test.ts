import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import type { MemoryActor, MemoryItem, MemoryRecallOutcome, MemoryRecallQuery } from "@corekg/memory";
import type { RetrievalInput, RetrievalItem, RetrievalOutput } from "@corekg/retrieval";
import {
  InternalKnowledgeSource,
  InternalMemorySource,
  QuerySourceRegistry,
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  type QueryExecutionInput,
  type QueryPrincipal,
  type RetrievalPort,
} from "../src/index.js";

async function captureError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected an AppError");
}

const userPrincipal: QueryPrincipal = { kind: "user", userId: 7, orgId: 3 };

function baseInput(overrides: Partial<QueryExecutionInput> = {}): QueryExecutionInput {
  return {
    orgId: 3,
    namespaceId: 42,
    sourcePublicId: "qs_internal",
    source: {
      publicId: "qs_internal",
      sourceKind: "internal_knowledge",
      ownerKey: "builtin",
      capabilities: {},
    },
    principal: userPrincipal,
    limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 },
    ...overrides,
  };
}

// Internal numeric ids are deliberately distinct from public ids so any leak
// through the adapter is visible in the mapped rows.
function passageItem(n: number, content = `passage ${n}`): RetrievalItem {
  return {
    kind: "passage",
    passageId: 100 + n,
    passagePublicId: `psh_${n}`,
    documentId: 200 + n,
    documentPublicId: `doc_${n}`,
    documentVersionId: 300 + n,
    documentVersionPublicId: `dvr_${n}`,
    namespaceId: 42,
    content,
    contentType: "markdown",
    headingPath: [],
    pageStart: null,
    pageEnd: null,
    scores: { recall: 0.5, rerank: null, final: 0.75 },
    evidence: [],
  };
}

const retrievalOutput = (items: RetrievalItem[]): RetrievalOutput => ({
  mode: "semantic",
  degraded: [],
  tookMs: 1,
  items,
});

function fakeRetrieval(output: RetrievalOutput): { port: RetrievalPort; calls: RetrievalInput[] } {
  const calls: RetrievalInput[] = [];
  return {
    calls,
    port: {
      async query(input) {
        calls.push(input);
        return output;
      },
    },
  };
}

function memoryItem(n: number, overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: 500 + n,
    publicId: `mem_${n}`,
    orgId: 3,
    namespaceId: 0,
    scopeType: "user",
    subjectUserId: 7,
    subjectAgentId: null,
    memoryType: "episodic",
    content: `memory ${n}`,
    contentHash: "hash",
    structured: {},
    importance: 0.5,
    confidence: 0.8,
    sensitivity: "internal",
    provenance: {},
    currentVersionId: null,
    supersededById: null,
    validFrom: new Date("2026-01-01T00:00:00Z"),
    validTo: null,
    lastAccessedAt: null,
    accessCount: 0,
    expiresAt: null,
    retentionClass: "memory_episodic",
    status: "active",
    createdBy: 7,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

const recallOutcome = (items: MemoryItem[]): MemoryRecallOutcome => ({
  items: items.map((item, index) => ({ item, score: 1 + index })),
  vectorUsed: false,
  degraded: [],
});

function fakeRecall(outcome: MemoryRecallOutcome): {
  port: { recall(actor: MemoryActor, input: MemoryRecallQuery): Promise<MemoryRecallOutcome> };
  calls: Array<[MemoryActor, MemoryRecallQuery]>;
} {
  const calls: Array<[MemoryActor, MemoryRecallQuery]> = [];
  return {
    calls,
    port: {
      async recall(actor, input) {
        calls.push([actor, input]);
        return outcome;
      },
    },
  };
}

const assertNoInternalIds = (rows: Array<Array<string | null>>): void => {
  for (const row of rows) {
    for (const cell of row) {
      expect(typeof cell === "string" || cell === null).toBe(true);
    }
  }
};

describe("InternalKnowledgeSource", () => {
  it("maps items to public columns/rows with the final score", async () => {
    const { port, calls } = fakeRetrieval(retrievalOutput([passageItem(1), passageItem(2)]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    const result = await source.execute(baseInput({ query: "revenue report" }));

    expect(result.columns).toEqual(["passage_id", "document_id", "content", "score"]);
    expect(result.rows).toEqual([
      ["psh_1", "doc_1", "passage 1", "0.75"],
      ["psh_2", "doc_2", "passage 2", "0.75"],
    ]);
    assertNoInternalIds(result.rows);
    expect(calls).toHaveLength(1);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(false);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(result.bytesReturned).toBeGreaterThan(0);
  });

  it("passes org, routed namespace, trimmed query, user ACL subject, topK cap and no evidence", async () => {
    const { port, calls } = fakeRetrieval(retrievalOutput([]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    await source.execute(baseInput({ query: "  revenue report  " }));

    expect(calls[0]).toEqual({
      orgId: 3,
      namespaceIds: [42],
      query: "revenue report",
      aclSubject: { type: "user", id: 7 },
      topK: 100,
      includeEvidence: false,
    });
  });

  it("uses the api key id as ACL subject for api_key principals", async () => {
    const { port, calls } = fakeRetrieval(retrievalOutput([]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    await source.execute(
      baseInput({ query: "q", principal: { kind: "api_key", userId: 7, orgId: 3, apiKeyId: 11 } }),
    );
    expect(calls[0]!.aclSubject).toEqual({ type: "api_key", id: 11 });
  });

  it("caps topK at limits.maxRows when smaller than 100", async () => {
    const { port, calls } = fakeRetrieval(retrievalOutput([]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    await source.execute(baseInput({ query: "q", limits: { maxRows: 5, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 } }));
    expect(calls[0]!.topK).toBe(5);
  });

  it("rejects missing/blank queries with 400 query_required before calling retrieval", async () => {
    const { port, calls } = fakeRetrieval(retrievalOutput([]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    for (const overrides of [{}, { query: "" }, { query: "   " }] satisfies Array<{ query?: string }>) {
      const error = await captureError(() => source.execute(baseInput(overrides)));
      expect(error.code).toBe("query_required");
      expect(error.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects api_key principals without an apiKeyId with 403", async () => {
    const { port } = fakeRetrieval(retrievalOutput([]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    const error = await captureError(() =>
      source.execute(baseInput({ query: "q", principal: { kind: "api_key", userId: 7, orgId: 3 } })),
    );
    expect(error.code).toBe("api_key_principal_required");
    expect(error.status).toBe(403);
  });

  it("truncates rows to limits.maxRows and flags the result", async () => {
    const { port } = fakeRetrieval(retrievalOutput([passageItem(1), passageItem(2), passageItem(3)]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    const result = await source.execute(
      baseInput({ query: "q", limits: { maxRows: 2, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 } }),
    );
    expect(result.rows.map((row) => row[0])).toEqual(["psh_1", "psh_2"]);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(true);
  });

  it("drops trailing rows until the serialized result fits limits.maxBytes", async () => {
    const { port } = fakeRetrieval(
      retrievalOutput([passageItem(1, "y".repeat(1000)), passageItem(2, "y".repeat(1000))]),
    );
    const source = new InternalKnowledgeSource({ retrieval: port });
    const result = await source.execute(
      baseInput({ query: "q", limits: { maxRows: QUERY_MAX_ROWS, maxBytes: 1500, timeoutMs: 15_000 } }),
    );
    expect(result.rows).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.bytesReturned).toBeLessThanOrEqual(1500);
  });

  it("propagates AppError codes from retrieval and wraps other errors as 502 query_source_failed", async () => {
    const upstream = new InternalKnowledgeSource({
      retrieval: {
        async query() {
          throw new AppError("permission_denied", 403, "space denied with SECRET detail");
        },
      },
    });
    const propagated = await captureError(() => upstream.execute(baseInput({ query: "q" })));
    expect(propagated.code).toBe("permission_denied");
    expect(propagated.status).toBe(403);

    const crashing = new InternalKnowledgeSource({
      retrieval: {
        async query() {
          throw new Error("driver exploded at SECRET-HOST");
        },
      },
    });
    const wrapped = await captureError(() => crashing.execute(baseInput({ query: "q" })));
    expect(wrapped.code).toBe("query_source_failed");
    expect(wrapped.status).toBe(502);
    expect(wrapped.message).not.toContain("SECRET-HOST");
  });

  it("describes static capabilities and default limits", async () => {
    const { port } = fakeRetrieval(retrievalOutput([]));
    const source = new InternalKnowledgeSource({ retrieval: port });
    const descriptor = await source.describe({ orgId: 3, namespaceId: 42, sourcePublicId: "qs_k" });
    expect(descriptor).toEqual({
      kind: "internal_knowledge",
      sourcePublicId: "qs_k",
      displayName: "Knowledge base",
      capabilities: {},
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 },
    });
  });
});

describe("InternalMemorySource", () => {
  it("maps items to public columns/rows with confidence", async () => {
    const { port, calls } = fakeRecall(recallOutcome([memoryItem(1), memoryItem(2)]));
    const source = new InternalMemorySource({ recall: port });
    const result = await source.execute(baseInput({ query: "coffee preference" }));

    expect(result.columns).toEqual(["memory_id", "scope", "type", "content", "confidence"]);
    expect(result.rows).toEqual([
      ["mem_1", "user", "episodic", "memory 1", "0.8"],
      ["mem_2", "user", "episodic", "memory 2", "0.8"],
    ]);
    assertNoInternalIds(result.rows);
    expect(result.rowCount).toBe(2);
    expect(calls).toHaveLength(1);
  });

  it("builds the actor from the principal and passes agentId/topK/scopes to recall", async () => {
    const { port, calls } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    await source.execute(
      baseInput({
        query: " prefs ",
        agentId: 9,
        input: { scopes: ["user", "namespace"], top_k: 5 },
        principal: { kind: "api_key", userId: 7, orgId: 3, apiKeyId: 11, sysRole: "sys_admin" },
      }),
    );
    const [actor, recallInput] = calls[0]!;
    expect(actor).toEqual({
      orgId: 3,
      namespaceId: 42,
      userId: 7,
      apiKeyId: 11,
      sysRole: "sys_admin",
      agentId: 9,
    });
    expect(recallInput).toEqual({ query: "prefs", scopes: ["user", "namespace"], agentId: 9, topK: 5 });
  });

  it("defaults to topK 10 and omits scopes/agentId when not provided", async () => {
    const { port, calls } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    await source.execute(baseInput({ query: "q" }));
    const [actor, recallInput] = calls[0]!;
    expect(Object.hasOwn(recallInput, "scopes")).toBe(false);
    expect(Object.hasOwn(recallInput, "agentId")).toBe(false);
    expect(Object.hasOwn(actor, "apiKeyId")).toBe(false);
    expect(recallInput.topK).toBe(10);
  });

  it("caps topK at limits.maxRows", async () => {
    const { port, calls } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    await source.execute(
      baseInput({ query: "q", input: { top_k: 50 }, limits: { maxRows: 3, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 } }),
    );
    expect(calls[0]![1].topK).toBe(3);
  });

  it("rejects missing/blank queries with 400 query_required before calling recall", async () => {
    const { port, calls } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    for (const overrides of [{}, { query: "" }, { query: "  " }] satisfies Array<{ query?: string }>) {
      const error = await captureError(() => source.execute(baseInput(overrides)));
      expect(error.code).toBe("query_required");
      expect(error.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it("rejects api_key principals without an apiKeyId with 403", async () => {
    const { port } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    const error = await captureError(() =>
      source.execute(baseInput({ query: "q", principal: { kind: "api_key", userId: 7, orgId: 3 } })),
    );
    expect(error.code).toBe("api_key_principal_required");
    expect(error.status).toBe(403);
  });

  it.each([
    ["non-object", "scopes"],
    ["array", ["user"]],
    ["unknown key", { order: "recent" }],
    ["unknown scope", { scopes: ["galaxy"] }],
    ["non-array scopes", { scopes: "user" }],
    ["top_k 0", { top_k: 0 }],
    ["top_k 101", { top_k: 101 }],
    ["non-integer top_k", { top_k: 2.5 }],
    ["non-number top_k", { top_k: "5" }],
  ])("rejects invalid input.input (%s) with 400 invalid_params", async (_label, raw) => {
    const { port, calls } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    const error = await captureError(() =>
      source.execute(baseInput({ query: "q", input: raw as Record<string, unknown> })),
    );
    expect(error.code).toBe("invalid_params");
    expect(error.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("drops empty scope lists back to the service default", async () => {
    const { port, calls } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    await source.execute(baseInput({ query: "q", input: { scopes: [] } }));
    expect(Object.hasOwn(calls[0]![1], "scopes")).toBe(false);
  });

  it("truncates rows to limits.maxRows", async () => {
    const { port } = fakeRecall(recallOutcome([memoryItem(1), memoryItem(2), memoryItem(3)]));
    const source = new InternalMemorySource({ recall: port });
    const result = await source.execute(
      baseInput({ query: "q", limits: { maxRows: 2, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 } }),
    );
    expect(result.rows.map((row) => row[0])).toEqual(["mem_1", "mem_2"]);
    expect(result.truncated).toBe(true);
    expect(result.rowCount).toBe(2);
  });

  it("propagates AppError codes from memory and wraps other errors as 502 query_source_failed", async () => {
    const upstream = new InternalMemorySource({
      recall: {
        async recall() {
          throw new AppError("namespace_denied", 403, "denied SECRET-NS");
        },
      },
    });
    const propagated = await captureError(() => upstream.execute(baseInput({ query: "q" })));
    expect(propagated.code).toBe("namespace_denied");
    expect(propagated.status).toBe(403);

    const crashing = new InternalMemorySource({
      recall: {
        async recall() {
          throw new Error("pool crashed SECRET-DSN");
        },
      },
    });
    const wrapped = await captureError(() => crashing.execute(baseInput({ query: "q" })));
    expect(wrapped.code).toBe("query_source_failed");
    expect(wrapped.status).toBe(502);
    expect(wrapped.message).not.toContain("SECRET-DSN");
  });

  it("describes static capabilities and default limits", async () => {
    const { port } = fakeRecall(recallOutcome([]));
    const source = new InternalMemorySource({ recall: port });
    const descriptor = await source.describe({ orgId: 3, namespaceId: 42, sourcePublicId: "qs_m" });
    expect(descriptor.kind).toBe("internal_memory");
    expect(descriptor.displayName).toBe("Agent memory");
    expect(descriptor.limits).toEqual({
      maxRows: QUERY_MAX_ROWS,
      maxBytes: QUERY_MAX_BYTES,
      timeoutMs: 15_000,
    });
  });
});

describe("registry seam", () => {
  it("resolves both internal adapters by kind and rejects unknown kinds", () => {
    const registry = new QuerySourceRegistry();
    const knowledge = new InternalKnowledgeSource({ retrieval: fakeRetrieval(retrievalOutput([])).port });
    const memory = new InternalMemorySource({ recall: fakeRecall(recallOutcome([])).port });
    registry.register(knowledge);
    registry.register(memory);
    expect(registry.resolve("internal_knowledge")).toBe(knowledge);
    expect(registry.resolve("internal_memory")).toBe(memory);
    expect(() => registry.resolve("saas_api")).toThrowError(AppError);
  });
});
