import { describe, expect, it } from "vitest";
import { AnswerService } from "../src/application/answer-service.js";
import type { ChatModelPort, ContextPort } from "../src/application/ports.js";

const input = {
  orgId: 1,
  spaceIds: [10],
  subject: { type: "user" as const, id: 2 },
  question: "退货政策是什么？",
};

function contextOf(items: Array<{ id: string; content: string }> = [], degraded: string[] = []): ContextPort {
  return {
    async resolve() {
      return {
        degraded,
        items: items.map((item) => ({
          passagePublicId: item.id,
          spaceId: 10,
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

function modelOf(reply: string, tokens = { in: 5, out: 7 }): ChatModelPort & {
  calls: Array<{ messages: Array<{ role: string; content: string }> }>;
} {
  const calls: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  return {
    calls,
    async chat(request) {
      calls.push({ messages: request.messages });
      return { content: reply, tokensIn: tokens.in, tokensOut: tokens.out };
    },
  };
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
        passagePublicId: "P1",
        documentPublicId: "DP1",
        documentVersionPublicId: "VP1",
        type: "document_passage",
        page: 3,
        blockId: "b1",
      },
    ]);
    expect(model.calls[0]!.messages[0]!.content).toContain("[1] 14 天无理由");
    expect(model.calls[0]!.messages[1]).toEqual({ role: "user", content: input.question });
  });

  it("keeps degraded markers from retrieval", async () => {
    const service = new AnswerService({
      context: contextOf([{ id: "P1", content: "x" }], ["rerank_unavailable"]),
      model: modelOf("ok"),
    });
    expect((await service.forest(input)).degraded).toEqual(["rerank_unavailable"]);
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
    expect(model.calls[0]!.messages).toEqual([{ role: "user", content: input.question }]);
  });
});
