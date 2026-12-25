import { describe, expect, it } from "vitest";
import { AgentAnswer, AnswerService } from "../src/application/answer-service.js";
import { ChatService, type TurnCompletedEvent } from "../src/application/chat-service.js";
import type { ContextPort } from "../src/application/ports.js";
import { FakeChatRepository } from "./support/fake-chat.repository.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";

function contextOf(): ContextPort {
  return {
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
            content: "policy",
            evidence: [{ publicId: "E1", type: "document_passage", page: 1, blockId: "b1" }],
          },
        ],
      };
    },
  };
}

function setup(
  model = new FakeChatModel(),
  hook?: (event: TurnCompletedEvent) => Promise<void> | void,
) {
  const repository = new FakeChatRepository();
  const context = contextOf();
  const errors: unknown[] = [];
  const service = new ChatService({
    repository,
    answers: new AnswerService({ context, model }),
    agent: new AgentAnswer({ context, model }),
    model,
    excel: fakeExcel,
    ...(hook === undefined ? {} : { onTurnCompleted: hook }),
    onTurnCompletedError: (error: unknown) => errors.push(error),
  });
  return { repository, service, errors };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function collect(
  service: ChatService,
  sessionId: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const types: string[] = [];
  for await (const event of service.askStream({
    orgId: 1,
    userId: 2,
    sessionId,
    question: "hi",
    ...(signal === undefined ? {} : { signal }),
  })) {
    types.push(event.type);
  }
  return types;
}

describe("chat turn-completed hook", () => {
  it("fires once per completed ask with the full event", async () => {
    const events: TurnCompletedEvent[] = [];
    const { repository, service } = setup(new FakeChatModel(), (event) => {
      events.push(event);
    });
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10, 20],
      mode: "forest",
    });
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "退货政策是什么？",
    });
    await flush();

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      orgId: 1,
      namespaceId: 10,
      userId: 2,
      sessionId: session.id,
      userMessageId: repository.messages[0]!.id,
      assistantMessageId: answer.id,
      question: "退货政策是什么？",
      answer: "answer[1]",
    });
  });

  it("fires once when a streamed turn completes", async () => {
    const events: TurnCompletedEvent[] = [];
    const { repository, service } = setup(new FakeChatModel(), (event) => {
      events.push(event);
    });
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
    });
    const types = await collect(service, session.id);
    await flush();

    expect(types).toContain("done");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      sessionId: session.id,
      userMessageId: repository.messages[0]!.id,
      question: "hi",
      answer: "answer[1]",
    });
  });

  it("keeps the response successful when the hook throws synchronously", async () => {
    const { service, errors } = setup(new FakeChatModel(), () => {
      throw new Error("hook_down");
    });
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
      question: "hi",
    });
    await flush();

    expect(answer.status).toBe("completed");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ message: "hook_down" });
  });

  it("keeps the response successful when the hook promise rejects", async () => {
    const { service, errors } = setup(new FakeChatModel(), async () => {
      throw new Error("enqueue_failed");
    });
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
      question: "hi",
    });
    await flush();

    expect(answer.status).toBe("completed");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ message: "enqueue_failed" });
  });

  it("does not fire for a failed turn", async () => {
    const events: TurnCompletedEvent[] = [];
    const { service } = setup(
      new FakeChatModel({ failChat: new Error("quota_exceeded") }),
      (event) => {
        events.push(event);
      },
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
    await flush();

    expect(events).toHaveLength(0);
  });

  it("does not fire for an aborted stream", async () => {
    const events: TurnCompletedEvent[] = [];
    const { service } = setup(new FakeChatModel({ hangOnAbort: true }), (event) => {
      events.push(event);
    });
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
    });
    const controller = new AbortController();
    const task = collect(service, session.id, controller.signal);
    setTimeout(() => controller.abort(), 10);
    await task;
    await flush();

    expect(events).toHaveLength(0);
  });
});
