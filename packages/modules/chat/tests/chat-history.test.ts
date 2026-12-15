import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { registerChatRoutes } from "../src/interfaces/chat.routes.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";
import { serviceWith } from "./support/chat-fixture.js";

function appWith() {
  const { service, repository } = serviceWith(new FakeChatModel());
  const app = createServer({
    service: "chat-history-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerChatRoutes(app, {
    service,
    repository,
    authenticator: {
      async authenticate() {},
      principalOf: (request) => ({
        kind: "user",
        userId: Number(request.headers["x-user"] ?? 2),
        orgId: 1,
      }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) => publicIds.map(() => 10),
      publicIds: async () => new Map([[10, "Ss1"]]),
    },
    authorizer: { require: async () => undefined },
    tables: fakeExcel.tables,
  });
  return { app, service, repository };
}

async function sessionOf(service: ReturnType<typeof serviceWith>["service"], title: string) {
  return service.createSession({ orgId: 1, userId: 2, namespaceIds: [10], mode: "forest", title });
}

describe("chat history routes", () => {
  it("pages sessions without repeats and hides other users' rows", async () => {
    const { app, service } = appWith();
    const first = await sessionOf(service, "First");
    const second = await sessionOf(service, "Second");
    const third = await sessionOf(service, "Third");
    await service.createSession({ orgId: 1, userId: 9, namespaceIds: [10], mode: "forest" });

    const page1 = await app.inject({ method: "GET", url: "/v3/chat/sessions?limit=2" });
    const body1 = page1.json() as { items: Array<{ public_id: string }>; next_cursor: string };
    expect(body1.items.map((item) => item.public_id)).toEqual([third.publicId, second.publicId]);
    expect(body1.next_cursor).toBe(second.publicId);

    const page2 = await app.inject({
      method: "GET",
      url: `/v3/chat/sessions?limit=2&cursor=${body1.next_cursor}`,
    });
    const body2 = page2.json() as { items: Array<{ public_id: string }>; next_cursor: null };
    expect(body2.items.map((item) => item.public_id)).toEqual([first.publicId]);
    expect(body2.next_cursor).toBeNull();
    expect(page1.payload).not.toContain('"id":');
    expect(page1.payload).not.toContain("user_id");
    await app.close();
  });

  it("renames, then deletes idempotently and 404s the detail", async () => {
    const { app, service } = appWith();
    const session = await sessionOf(service, "Old");

    const patched = await app.inject({
      method: "PATCH",
      url: `/v3/chat/sessions/${session.publicId}`,
      payload: { title: "New" },
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as { title: string }).title).toBe("New");

    expect(
      (await app.inject({ method: "DELETE", url: `/v3/chat/sessions/${session.publicId}` }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: "DELETE", url: `/v3/chat/sessions/${session.publicId}` }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: `/v3/chat/sessions/${session.publicId}` }))
        .statusCode,
    ).toBe(404);
    await app.close();
  });

  it("pages messages backwards with a public cursor", async () => {
    const { app, service } = appWith();
    const session = await sessionOf(service, "Messages");
    for (let index = 0; index < 3; index += 1) {
      await service.ask({
        orgId: 1,
        userId: 2,
        sessionId: session.id,
        question: `question ${index}`,
      });
    }

    const page1 = await app.inject({
      method: "GET",
      url: `/v3/chat/sessions/${session.publicId}/messages?limit=4`,
    });
    const body1 = page1.json() as {
      items: Array<{ public_id: string }>;
      next_cursor: string;
    };
    expect(body1.items).toHaveLength(4);
    const page2 = await app.inject({
      method: "GET",
      url: `/v3/chat/sessions/${session.publicId}/messages?limit=4&before_id=${body1.next_cursor}`,
    });
    const body2 = page2.json() as { items: Array<{ public_id: string }> };
    expect(body2.items).toHaveLength(2);
    const ids = new Set([...body1.items, ...body2.items].map((item) => item.public_id));
    expect(ids.size).toBe(6);
    expect(page1.payload).not.toContain('"id":');
    await app.close();
  });

  it("404s another user's message and stores feedback updates", async () => {
    const { app, repository, service } = appWith();
    const session = await sessionOf(service, "Feedback");
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
    });

    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v3/chat/messages/${answer.publicId}/feedback`,
          headers: { "x-user": "9" },
          payload: { rating: "like" },
        })
      ).statusCode,
    ).toBe(404);

    const first = await app.inject({
      method: "POST",
      url: `/v3/chat/messages/${answer.publicId}/feedback`,
      payload: { rating: "like" },
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: "POST",
      url: `/v3/chat/messages/${answer.publicId}/feedback`,
      payload: { rating: "dislike", comment: "wrong" },
    });
    const secondBody = second.json() as { rating: string; comment: string; public_id: string };
    expect(secondBody).toMatchObject({ rating: "dislike", comment: "wrong" });
    expect(secondBody.public_id).toBe((first.json() as { public_id: string }).public_id);
    expect(repository.feedback).toHaveLength(1);
    await app.close();
  });

  it("keeps favorites idempotent and lists them", async () => {
    const { app, service } = appWith();
    const session = await sessionOf(service, "Favorites");
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: `/v3/chat/messages/${answer.publicId}/favorite`,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ favorited: true });
    }
    const list = await app.inject({ method: "GET", url: "/v3/chat/favorites" });
    const body = list.json() as { items: Array<{ public_id: string }> };
    expect(body.items.map((item) => item.public_id)).toEqual([answer.publicId]);

    await app.inject({
      method: "DELETE",
      url: `/v3/chat/messages/${answer.publicId}/favorite`,
    });
    expect(
      (
        await app.inject({ method: "GET", url: "/v3/chat/favorites" })
      ).json(),
    ).toEqual({ items: [] });
    await app.close();
  });

  it("rejects a cursor from another session", async () => {
    const { app, service } = appWith();
    const session = await sessionOf(service, "A");
    const other = await sessionOf(service, "B");
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: other.id,
      question: "hi",
    });
    const response = await app.inject({
      method: "GET",
      url: `/v3/chat/sessions/${session.publicId}/messages?before_id=${answer.publicId}`,
    });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { code: string }).code).toBe("invalid_argument");
    await app.close();
  });
});
