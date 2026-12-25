import { describe, expect, it } from "vitest";
import { AgentAnswer, AnswerService, ChatService, PiAgentAnswer } from "../src/index.js";
import type { ChatModelPort, ContextPort } from "../src/application/ports.js";
import { FakeChatRepository } from "./support/fake-chat.repository.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";
import { contextWith, serviceWith } from "./support/chat-fixture.js";

function agentSession(service: ChatService) {
  return service.createSession({ orgId: 1, userId: 2, namespaceIds: [10], mode: "agent" });
}

describe("agent mode with Pi Agent Core", () => {
  it("calls the knowledge tool, feeds the result back, and returns citations", async () => {
    const model = new FakeChatModel({
      toolReplies: [
        {
          toolCalls: [
            { id: "call-1", name: "search_knowledge", arguments: { query: "退货" } },
          ],
        },
        { content: "14 天无理由退货[1]", tokensIn: 11, tokensOut: 13 },
      ],
    });
    const { service } = serviceWith(model, contextWith([{ id: "P1", content: "14 天无理由" }]));
    const session = await agentSession(service);
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货政策？",
    });

    expect(answer.content).toBe("14 天无理由退货[1]");
    expect(answer.references.map((reference) => reference.refPublicId)).toEqual(["P1"]);
    expect(answer.tokensIn).toBe(16);
    expect(answer.tokensOut).toBe(20);
    expect(model.toolCalls).toHaveLength(2);
    expect(model.toolCalls[0]!.tools.map((tool) => tool.name)).toEqual(["search_knowledge"]);
    expect(model.toolCalls[0]!.messages).toEqual([
      { role: "user", content: "退货政策？" },
    ]);
    expect(model.toolCalls[1]!.messages.some((message) => message.role === "tool")).toBe(true);
    expect(
      model.toolCalls[1]!.messages.find((message) => message.role === "tool")?.content,
    ).toContain("[1] 14 天无理由");
  });

  it("dedupes citations when the agent searches more than once", async () => {
    const model = new FakeChatModel({
      toolReplies: [
        {
          toolCalls: [
            { id: "call-1", name: "search_knowledge", arguments: { query: "退货" } },
          ],
        },
        {
          toolCalls: [
            { id: "call-2", name: "search_knowledge", arguments: { query: "运费" } },
          ],
        },
        { content: "同一资料[1]" },
      ],
    });
    const { service } = serviceWith(model, contextWith([{ id: "P1", content: "policy" }]));
    const session = await agentSession(service);
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货和运费？",
    });

    expect(answer.references).toHaveLength(1);
    expect(answer.content).toBe("同一资料[1]");
    const toolMessage = model.toolCalls[2]!.messages.filter(
      (message) => message.role === "tool",
    )[1];
    expect(toolMessage?.content).toContain("[1] policy");
    expect(toolMessage?.content).not.toContain("[2]");
  });

  it("answers directly when the model does not call a tool", async () => {
    const model = new FakeChatModel({
      toolReplies: [{ content: "你好" }],
    });
    const { service } = serviceWith(model);
    const session = await agentSession(service);
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
    });

    expect(answer.content).toBe("你好");
    expect(answer.references).toEqual([]);
    expect(model.toolCalls).toHaveLength(1);
  });

  it("marks the assistant message aborted when the caller aborts", async () => {
    const model = new FakeChatModel();
    const repository = new FakeChatRepository();
    const context = contextWith();
    const service = new ChatService({
      repository,
      answers: new AnswerService({ context, model }),
      agent: new AgentAnswer({ context, model }),
      piAgent: new PiAgentAnswer({ context, model }),
      model,
      excel: fakeExcel,
    });
    const session = await agentSession(service);
    const controller = new AbortController();
    controller.abort();
    const events = [];
    for await (const event of service.askStream({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
      signal: controller.signal,
    })) {
      events.push(event);
    }

    expect(events).toEqual([]);
    expect(repository.messages[1]).toMatchObject({ status: "aborted" });
  });

  it("passes the request scope and permission subject to the knowledge tool", async () => {
    const calls: Parameters<ContextPort["resolve"]>[0][] = [];
    const context: ContextPort = {
      async resolve(input) {
        calls.push(input);
        return {
          degraded: [],
          items: [
            {
              kind: "passage",
              passagePublicId: "P1",
              namespaceId: 11,
              documentPublicId: "D1",
              documentVersionPublicId: "V1",
              content: "scope content",
              evidence: [{ publicId: "E1", type: "document_passage", page: null, blockId: "" }],
            },
          ],
        };
      },
    };
    const model = new FakeChatModel({
      toolReplies: [
        {
          toolCalls: [
            { id: "call-1", name: "search_knowledge", arguments: { query: "权限范围" } },
          ],
        },
        { content: "ok" },
      ],
    });
    const agent = new PiAgentAnswer({ context, model });

    await agent.run({
      orgId: 7,
      namespaceIds: [10, 11],
      subject: { type: "api_key", id: 9 },
      question: "权限范围？",
    });

    expect(calls).toEqual([
      {
        orgId: 7,
        namespaceIds: [10, 11],
        subject: { type: "api_key", id: 9 },
        task: { type: "qa", subjects: [{ type: "query", name: "权限范围" }] },
        topK: 10,
      },
    ]);
  });

  it("blocks further searches after the tool-call budget is spent", async () => {
    let resolves = 0;
    const context: ContextPort = {
      async resolve() {
        resolves += 1;
        return { degraded: [], items: [] };
      },
    };
    const model = new FakeChatModel({
      toolReplies: [
        {
          toolCalls: [
            { id: "call-1", name: "search_knowledge", arguments: { query: "第一次" } },
          ],
        },
        {
          toolCalls: [
            { id: "call-2", name: "search_knowledge", arguments: { query: "第二次" } },
          ],
        },
        { content: "已依据现有资料回答" },
      ],
    });
    const agent = new PiAgentAnswer({ context, model, maxToolCalls: 1 });
    const result = await agent.run({
      orgId: 1,
      namespaceIds: [10],
      subject: { type: "user", id: 2 },
      question: "多搜几次",
    });

    expect(result.content).toBe("已依据现有资料回答");
    expect(resolves).toBe(1);
    expect(model.toolCalls).toHaveLength(3);
    const toolMessages = model.toolCalls[2]!.messages.filter(
      (message) => message.role === "tool",
    );
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[1]?.content).toContain("检索次数已达上限");
  });

  it("times out a stalled tool-calling model", async () => {
    const model = new FakeChatModel({ hangToolsOnAbort: true });
    const agent = new PiAgentAnswer({
      context: contextWith(),
      model,
      timeoutMs: 20,
    });
    await expect(
      agent.run({
        orgId: 1,
        namespaceIds: [10],
        subject: { type: "user", id: 2 },
        question: "slow",
      }),
    ).rejects.toMatchObject({ code: "agent_timeout", status: 504 });
  });

  it("rejects with 501 when the model gateway has no tool calling", async () => {
    const model: ChatModelPort = {
      async chat() {
        return { content: "", tokensIn: 0, tokensOut: 0 };
      },
      async *chatStream() {
        yield { delta: "", tokensOut: 0 };
      },
    };
    const agent = new PiAgentAnswer({ context: contextWith(), model });
    await expect(
      agent.run({
        orgId: 1,
        namespaceIds: [10],
        subject: { type: "user", id: 2 },
        question: "hi",
      }),
    ).rejects.toMatchObject({
      code: "model_tool_calling_unavailable",
      status: 501,
    });
  });

  it("streams agent answers through the session endpoint", async () => {
    const model = new FakeChatModel({
      toolReplies: [
        {
          toolCalls: [
            { id: "call-1", name: "search_knowledge", arguments: { query: "退货" } },
          ],
        },
        { content: "14 天[1]" },
      ],
    });
    const { service } = serviceWith(model, contextWith([{ id: "P1", content: "14 天" }]));
    const session = await agentSession(service);
    const events = [];
    for await (const event of service.askStream({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货？",
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "message",
      "delta",
      "references",
      "done",
    ]);
    expect(events[1]).toMatchObject({ type: "delta", content: "14 天[1]" });
    expect(events[2]).toMatchObject({
      type: "references",
      references: [expect.objectContaining({ refPublicId: "P1" })],
    });
  });

  it("supports agent mode for stateless answers", async () => {
    const model = new FakeChatModel({
      toolReplies: [{ content: "stateless" }],
    });
    const { service } = serviceWith(model);
    const answer = await service.answerOnce({
      orgId: 1,
      subjectId: 2,
      subjectType: "user",
      namespaceIds: [10],
      question: "hi",
      mode: "agent",
    });

    expect(answer.content).toBe("stateless");
    expect(model.toolCalls).toHaveLength(1);
  });

  it("preserves the underlying model error", async () => {
    const model = new FakeChatModel({ failChatTools: new Error("quota_exceeded") });
    const context: ContextPort = contextWith();
    const agent = new PiAgentAnswer({ context, model });
    await expect(
      agent.run({
        orgId: 1,
        namespaceIds: [10],
        subject: { type: "user", id: 2 },
        question: "hi",
      }),
    ).rejects.toThrow("quota_exceeded");
  });
});
