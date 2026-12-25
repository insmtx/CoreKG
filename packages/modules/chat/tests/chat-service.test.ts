import { describe, expect, it } from "vitest";
import { AgentAnswer, AnswerService } from "../src/application/answer-service.js";
import { ChatService } from "../src/application/chat-service.js";
import type { ContextPort } from "../src/application/ports.js";
import { FakeChatRepository } from "./support/fake-chat.repository.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";

function modelOf(reply = "answer[1]"): FakeChatModel {
  return new FakeChatModel({ reply });
}

function contextOf(): ContextPort {
  return {
    async resolve() {
      return {
        degraded: ["rerank_unavailable"],
        items: [
          {
            kind: "passage",
            passagePublicId: "P1",
            namespaceId: 10,
            documentPublicId: "D1",
            documentVersionPublicId: "V1",
            content: "policy",
            evidence: [
              { publicId: "E1", type: "document_passage", page: 1, blockId: "b1" },
            ],
          },
        ],
      };
    },
  };
}

function serviceOf(model: FakeChatModel = modelOf()) {
  const repository = new FakeChatRepository();
  const context = contextOf();
  return {
    model,
    repository,
    service: new ChatService({
      repository,
      answers: new AnswerService({ context, model }),
      agent: new AgentAnswer({ context, model }),
      model,
      excel: fakeExcel,
    }),
  };
}

describe("chat service", () => {
  it("rejects sessions without a space scope", async () => {
    const { service } = serviceOf();
    await expect(
      service.createSession({ orgId: 1, userId: 2, namespaceIds: [], mode: "forest" }),
    ).rejects.toThrow("namespace_ids_required");
  });

  it("stores a forest answer with citations and a derived title", async () => {
    const { repository, service } = serviceOf();
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
    });
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货政策是什么？",
    });

    expect(answer).toMatchObject({
      status: "completed",
      content: "answer[1]",
      tokensIn: 5,
      tokensOut: 7,
      degraded: ["rerank_unavailable"],
    });
    expect(answer.references[0]).toMatchObject({ kind: "passage", passagePublicId: "P1" });
    expect(repository.sessions[0]!.title).toBe("退货政策是什么？");
    expect(repository.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const stored = await repository.findMessageByPublicId(1, answer.publicId);
    expect(stored?.references[0]).toMatchObject({ kind: "passage", documentVersionPublicId: "V1" });
  });

  it("answers direct mode without references", async () => {
    const { service } = serviceOf(modelOf("plain"));
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "direct",
    });
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hello",
    });
    expect(answer.references).toEqual([]);
    expect(answer.degraded).toEqual([]);
  });

  it("hides another user's session behind 404", async () => {
    const { service } = serviceOf();
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
    });
    await expect(
      service.ask({ orgId: 1, userId: 3, sessionId: session.id, question: "hi" }),
    ).rejects.toThrow("chat_session_not_found");
  });

  it("records a failed message once and rethrows the model error", async () => {
    const { repository, service } = serviceOf(
      new FakeChatModel({ failChat: new Error("quota_exceeded") }),
    );
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
    });
    await expect(
      service.ask({ orgId: 1, userId: 2, sessionId: session.id, question: "hi" }),
    ).rejects.toThrow("quota_exceeded");

    const messages = repository.messages;
    expect(messages.map((message) => message.status)).toEqual(["completed", "failed"]);
    expect(messages[1]!.error).toBe("quota_exceeded");
    expect(messages[1]!.content).toBe("");
  });

  it("reports graph_query_unavailable when the graph port is not configured", async () => {
    const { service } = serviceOf();
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "graph",
    });
    await expect(
      service.ask({ orgId: 1, userId: 2, sessionId: session.id, question: "hi" }),
    ).rejects.toMatchObject({ status: 501, message: "graph_query_unavailable" });
  });
});
