import { describe, expect, it } from "vitest";
import { ContextService } from "../src/application/context-service.js";
import type { ContextRetrievalPort } from "../src/application/ports.js";

const now = new Date("2026-12-04T00:00:00Z");

function retrievalOf(
  items: Array<{
    id: string;
    content: string;
    final: number;
    tokens?: number;
    createdAt?: Date;
  }>,
  degraded: string[] = [],
): ContextRetrievalPort {
  return {
    async query() {
      return {
        degraded,
        items: items.map((item) => ({
          kind: "passage" as const,
          passagePublicId: item.id,
          documentPublicId: `D${item.id}`,
          documentVersionPublicId: `V${item.id}`,
          namespaceId: 10,
          content: item.content,
          tokenCount: item.tokens ?? 10,
          ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }),
          scores: { final: item.final },
          evidence: [
            { publicId: `E${item.id}`, type: "document_passage", page: 1, blockId: "b1" },
          ],
        })),
      };
    },
  };
}

const passageIds = (items: Array<{ kind: string; passagePublicId?: string }>): string[] =>
  items.flatMap((item) => (item.kind === "passage" ? [item.passagePublicId ?? ""] : []));

describe("context service", () => {
  it("orders by the template weight, dedupes and keeps evidence", async () => {
    const service = new ContextService({
      now: () => now,
      retrieval: retrievalOf([
        { id: "old", content: "policy", final: 0.9, createdAt: new Date("2025-01-01") },
        { id: "new", content: "policy", final: 0.5, createdAt: now },
      ]),
    });
    const result = await service.resolve({
      orgId: 1,
      namespaceId: 10,
      subject: { type: "user", id: 2 },
      task: { type: "qa", subjects: [] },
    });
    expect(passageIds(result.items)).toEqual(["new", "old"]);
    expect((result.items[0]!.kind === "passage" ? result.items[0]!.evidence[0]!.publicId : "")).toBe("Enew");
  });

  it("drops whole items that do not fit the token budget", async () => {
    const service = new ContextService({
      now: () => now,
      retrieval: retrievalOf([
        { id: "a", content: "a", final: 1, tokens: 60 },
        { id: "b", content: "b", final: 0.9, tokens: 60 },
        { id: "c", content: "c", final: 0.8, tokens: 25 },
      ]),
    });
    const result = await service.resolve({
      orgId: 1,
      namespaceId: 10,
      subject: { type: "user", id: 2 },
      task: { type: "qa", subjects: [] },
      maxTokens: 100,
    });
    expect(passageIds(result.items)).toEqual(["a", "c"]);
    expect(result.totalTokens).toBe(85);
    expect(result.droppedItems).toBe(1);
  });

  it("adds the after_sales subject match and passes degradation through", async () => {
    const service = new ContextService({
      now: () => now,
      retrieval: retrievalOf(
        [
          { id: "hit", content: "X100 manual", final: 0.5 },
          { id: "miss", content: "other", final: 0.6 },
        ],
        ["rerank_unavailable"],
      ),
    });
    const result = await service.resolve({
      orgId: 1,
      namespaceId: 10,
      subject: { type: "api_key", id: 3 },
      task: {
        type: "after_sales",
        subjects: [{ type: "product", name: "X100" }],
      },
    });
    expect(passageIds(result.items)[0]).toBe("hit");
    expect(result.degraded).toEqual(["rerank_unavailable"]);
  });

  it("passes the raw subject query as scopeQuery while keeping template keywords for recall", async () => {
    let captured: { query?: string | undefined; scopeQuery?: string | undefined } = {};
    const service = new ContextService({
      retrieval: {
        async query(input) {
          captured = { query: input.query, scopeQuery: input.scopeQuery };
          return { degraded: [], items: [] };
        },
      },
    });
    await service.resolve({
      orgId: 1,
      namespaceId: 10,
      subject: { type: "user", id: 2 },
      task: {
        type: "qa",
        subjects: [{ type: "question", name: "第一部分 总则 讲了什么" }],
      },
    });
    expect(captured.query).toContain("第一部分 总则 讲了什么");
    expect(captured.query).toContain("文档");
    expect(captured.query).toContain("知识库");
    expect(captured.scopeQuery).toBe("第一部分 总则 讲了什么");
  });

  it("requires at least one namespace", async () => {
    const service = new ContextService({ retrieval: retrievalOf([]) });
    await expect(
      service.resolve({
        orgId: 1,
        namespaceId: 0,
        subject: { type: "user", id: 2 },
        task: { type: "qa", subjects: [] },
      }),
    ).rejects.toThrow("namespace_id_required");
  });

  it("rejects an unknown task type", async () => {
    const service = new ContextService({ retrieval: retrievalOf([]) });
    await expect(
      service.resolve({
        orgId: 1,
        namespaceId: 10,
        subject: { type: "user", id: 2 },
        // The route schema only allows qa/after_sales; callers can still bypass it.
        task: { type: "unknown" as "qa", subjects: [] },
      }),
    ).rejects.toThrow("context_task_type_unsupported");
  });
});
