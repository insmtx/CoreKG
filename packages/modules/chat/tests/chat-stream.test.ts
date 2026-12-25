import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import { AgentAnswer, AnswerService } from "../src/application/answer-service.js";
import { ChatService, type ChatStreamEvent } from "../src/application/chat-service.js";
import type { ContextPort } from "../src/application/ports.js";
import { registerChatRoutes } from "../src/interfaces/chat.routes.js";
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
            evidence: [
              { publicId: "E1", type: "document_passage", page: 1, blockId: "b1" },
            ],
          },
        ],
      };
    },
  };
}

function setup(model = new FakeChatModel()) {
  const repository = new FakeChatRepository();
  const context = contextOf();
  const service = new ChatService({
    repository,
    answers: new AnswerService({ context, model }),
    agent: new AgentAnswer({ context, model }),
    model,
    excel: fakeExcel,
  });
  const app = createServer({
    service: "chat-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerChatRoutes(app, {
    service,
    repository,
    authenticator: {
      async authenticate(request) {
        if (request.headers.authorization !== "Bearer good") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ kind: "user", userId: 2, orgId: 1 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) => publicIds.map(() => 10),
      publicIds: async () => new Map([[10, "Ss1"]]),
    },
    authorizer: { require: async () => undefined },
    tables: fakeExcel.tables,
  });
  return { app, repository, service };
}

async function createSession(service: ChatService) {
  return service.createSession({ orgId: 1, userId: 2, namespaceIds: [10], mode: "forest" });
}

async function collect(
  service: ChatService,
  sessionId: number,
  signal?: AbortSignal,
): Promise<ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  for await (const event of service.askStream({
    orgId: 1,
    userId: 2,
    sessionId,
    question: "退货政策？",
    ...(signal === undefined ? {} : { signal }),
  })) {
    events.push(event);
  }
  return events;
}

describe("chat streaming service", () => {
  it("emits message, deltas, references and done in order", async () => {
    const { service, repository } = setup();
    const session = await createSession(service);
    const events = await collect(service, session.id);

    expect(events.map((event) => event.type)).toEqual([
      "message",
      "delta",
      "delta",
      "references",
      "done",
    ]);
    const done = events.at(-1);
    expect(done).toMatchObject({ type: "done", usage: { in: 0, out: 7 } });
    expect(repository.messages[1]).toMatchObject({
      status: "completed",
      content: "answer[1]",
    });
  });

  it("persists aborted without a done event when the caller aborts", async () => {
    const model = new FakeChatModel({ hangOnAbort: true });
    const { service, repository } = setup(model);
    const session = await createSession(service);
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];

    const task = (async () => {
      for await (const event of service.askStream({
        orgId: 1,
        userId: 2,
        sessionId: session.id,
        question: "hi",
        signal: controller.signal,
      })) {
        events.push(event);
      }
    })();
    // The upstream never yields; a disconnect is what stops it.
    setTimeout(() => controller.abort(), 10);
    await task;

    expect(events).toEqual([]);
    expect(repository.messages[1]).toMatchObject({
      status: "aborted",
      references: [
        {
          kind: "passage",
          refPublicId: "P1",
          passagePublicId: "P1",
          documentPublicId: "D1",
          documentVersionPublicId: "V1",
          type: "document_passage",
        },
      ],
    });
  });

  it("yields one error event after the first delta and no done", async () => {
    const model = new FakeChatModel({ failStreamAfterFirst: new Error("upstream died") });
    const { service, repository } = setup(model);
    const session = await createSession(service);
    const events = await collect(service, session.id);

    expect(events.map((event) => event.type)).toEqual(["message", "delta", "error"]);
    expect(repository.messages[1]).toMatchObject({
      status: "failed",
      error: "upstream died",
      content: "ans",
    });
  });

  it("throws before the first event so quota errors stay plain 429", async () => {
    const model = new FakeChatModel({
      failStreamBeforeFirst: new AppError("quota_exceeded", 429, "monthly token quota spent"),
    });
    const { app, service } = setup(model);
    const session = await createSession(service);

    const response = await app.inject({
      method: "POST",
      url: `/v3/chat/sessions/${session.publicId}/messages`,
      headers: { authorization: "Bearer good" },
      payload: { question: "hi", stream: true },
    });
    expect(response.statusCode).toBe(429);
    expect(response.headers["content-type"]).toContain("application/json");
    await app.close();
  });

  it("streams SSE events and ends after done", async () => {
    const { app, service } = setup();
    const session = await createSession(service);
    const response = await app.inject({
      method: "POST",
      url: `/v3/chat/sessions/${session.publicId}/messages`,
      headers: { authorization: "Bearer good" },
      payload: { question: "退货政策？", stream: true },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    const body = response.payload;
    expect(body).toContain("event: message");
    expect(body).toContain("event: delta");
    expect(body).toContain("event: references");
    expect(body).toContain("event: done");
    expect(body.indexOf("event: message")).toBeLessThan(body.indexOf("event: delta"));
    expect(body.indexOf("event: done")).toBeGreaterThan(body.indexOf("event: references"));
    expect(body.match(/event: done/g)).toHaveLength(1);
    await app.close();
  });

  it("returns the same fields without SSE when stream is false", async () => {
    const { app, service } = setup();
    const session = await createSession(service);
    const response = await app.inject({
      method: "POST",
      url: `/v3/chat/sessions/${session.publicId}/messages`,
      headers: { authorization: "Bearer good" },
      payload: { question: "退货政策？" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      usage: { in: 5, out: 7 },
      degraded: [],
    });
    expect(body.message).toMatchObject({ status: "completed", content: "answer[1]" });
    expect(body.references).toHaveLength(1);
    expect(body).not.toHaveProperty("org_id");
    await app.close();
  });
});
