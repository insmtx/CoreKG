import { describe, expect, it } from "vitest";
import { AnswerService } from "../src/application/answer-service.js";
import type { ContextPort } from "../src/application/ports.js";
import { FakeChatModel } from "./support/fake-model.js";

const input = {
  orgId: 1,
  namespaceId: 10,
  subject: { type: "user" as const, id: 2 },
  question: "退货政策是什么？",
};

function contextOf(items: Array<{ id: string; content: string }> = [], degraded: string[] = []): ContextPort {
  return {
    async resolve() {
      return {
        degraded,
        items: items.map((item) => ({
          kind: "passage" as const,
          passagePublicId: item.id,
          namespaceId: 10,
          documentPublicId: `D${item.id}`,
          documentVersionPublicId: `V${item.id}`,
          content: item.content,
          evidence: [
            { publicId: `E${item.id}`, type: "document_passage", page: 3, blockId: "b1" },
          ],
        })),
      };
    },
  };
}

function modelOf(reply: string, tokens = { in: 5, out: 7 }): FakeChatModel {
  return new FakeChatModel({
    reply,
    tokensIn: tokens.in,
    tokensOut: tokens.out,
  });
}

describe("answer service", () => {
  it("grounds forest answers and snapshots citations from context", async () => {
    const model = modelOf("14 天[1]");
    const service = new AnswerService({
      context: contextOf([{ id: "P1", content: "14 天无理由" }]),
      model,
    });
    const result = await service.forest(input);

    expect(result.content).toBe("14 天[1]");
    expect(result.references).toEqual([
      {
        kind: "passage",
        refPublicId: "P1",
        passagePublicId: "P1",
        documentPublicId: "DP1",
        documentVersionPublicId: "VP1",
        type: "document_passage",
        page: 3,
        blockId: "b1",
        quote: "14 天无理由",
      },
    ]);
    expect(model.chatCalls[0]!.messages[0]!.content).toContain("[1] 14 天无理由");
    expect(model.chatCalls[0]!.messages[0]!.content).toContain("逐字引用资料原文");
    expect(model.chatCalls[0]!.messages[1]).toEqual({ role: "user", content: input.question });
    expect(model.chatCalls[0]!.temperature).toBe(0);
    expect(model.chatCalls[0]!.maxTokens).toBe(1200);
  });

  it("keeps degraded markers from retrieval", async () => {
    const service = new AnswerService({
      context: contextOf([{ id: "P1", content: "x" }], ["rerank_unavailable"]),
      model: modelOf("ok"),
    });
    expect((await service.forest(input)).degraded).toEqual(["rerank_unavailable"]);
  });

  it("distinguishes QA pairs by kind and keeps location for evidence-less passages", async () => {
    const model = modelOf("ok[1][2]");
    const service = new AnswerService({
      context: {
        async resolve() {
          return {
            degraded: [],
            items: [
              {
                kind: "passage",
                passagePublicId: "P1",
                namespaceId: 10,
                documentPublicId: "D1",
                documentVersionPublicId: "V1",
                content: "普通语段原文",
                contentType: "text",
                headingPath: ["第一章"],
                evidence: [],
              },
              {
                kind: "qa",
                qaPublicId: "Q1",
                namespaceId: 10,
                question: "标准问答问题",
                content: "标准问答对答案",
              },
            ],
          };
        },
      },
      model,
    });
    const result = await service.forest(input);
    const prompt = model.chatCalls[0]!.messages[0]!.content;
    expect(prompt).toContain("标准问答对 问题：标准问答问题 答案：标准问答对答案");
    expect(prompt).toContain("优先采用该答案");
    expect(result.references).toEqual([
      {
        kind: "passage",
        refPublicId: "P1",
        passagePublicId: "P1",
        documentPublicId: "D1",
        documentVersionPublicId: "V1",
        type: "document_passage",
        page: null,
        blockId: "",
        headingPath: ["第一章"],
        quote: "普通语段原文",
      },
      {
        kind: "qa",
        refPublicId: "Q1",
        type: "qa_pair",
        page: null,
        blockId: "",
        quote: "标准问答对答案",
      },
    ]);
  });

  it("keeps QA source location in citation snapshots", async () => {
    const service = new AnswerService({
      context: {
        async resolve() {
          return {
            degraded: [],
            items: [
              {
                kind: "qa",
                qaPublicId: "Q1",
                namespaceId: 10,
                question: "标准问答问题",
                content: "标准问答对答案",
                sourceDocumentPublicId: "doc1",
                sourceSheetPublicId: "sheet1",
                sourceRow: 5,
              },
            ],
          };
        },
      },
      model: modelOf("ok[1]"),
    });
    const result = await service.forest(input);
    expect(result.references[0]).toMatchObject({
      kind: "qa",
      sourceDocumentPublicId: "doc1",
      sourceSheetPublicId: "sheet1",
      sourceRow: 5,
    });
  });

  it("direct answers ask the model without retrieval", async () => {
    const model = modelOf("hello");
    const service = new AnswerService({
      context: {
        async resolve() {
          throw new Error("direct must not retrieve");
        },
      },
      model,
    });
    const result = await service.direct(input);
    expect(result.references).toEqual([]);
    expect(result.degraded).toEqual([]);
    expect(model.chatCalls[0]!.messages[0]!.role).toBe("system");
    expect(model.chatCalls[0]!.messages[0]!.content).toContain("通用对话助手");
    expect(model.chatCalls[0]!.messages[1]).toEqual({ role: "user", content: input.question });
    expect(model.chatCalls[0]!.maxTokens).toBe(600);
  });
});
