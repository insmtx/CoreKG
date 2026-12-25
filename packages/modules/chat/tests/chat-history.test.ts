import { describe, expect, it } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import { registerChatRoutes } from "../src/interfaces/chat.routes.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";
import { serviceWith } from "./support/chat-fixture.js";

function appWith(options: {
  spaces?: {
    resolve: (orgId: number, publicIds: string[]) => Promise<number[]>;
    publicIds: (orgId: number, ids: number[]) => Promise<Map<number, string>>;
  };
  authorizer?: { require: (input: { namespaceId: number }) => Promise<void> };
} = {}) {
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
    spaces: options.spaces ?? {
      resolve: async (_orgId, publicIds) => publicIds.map(() => 10),
      publicIds: async () => new Map([[10, "Ss1"]]),
    },
    authorizer: options.authorizer ?? { require: async () => undefined },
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

  it("filters sessions by namespace and combines with project and cursor", async () => {
    const spaces = {
      resolve: async (_orgId: number, publicIds: string[]) =>
        publicIds.map((id) => {
          if (id === "ns1") return 10;
          if (id === "ns2") return 11;
          throw new AppError("not_found", 404, "namespace_not_found");
        }),
      publicIds: async () => new Map([[10, "ns1"], [11, "ns2"]]),
    };
    const { app, service, repository } = appWith({ spaces });
    const ns1Session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
      title: "ns1",
    });
    const ns2Session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [11],
      mode: "forest",
      title: "ns2",
    });
    const bothSession = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10, 11],
      mode: "forest",
      title: "both",
    });
    const project = await repository.createProject({ orgId: 1, userId: 2, name: "P" });
    await repository.updateSession(1, 2, bothSession.id, { projectId: project.id });

    const ns1 = await app.inject({ method: "GET", url: "/v3/chat/sessions?namespace_id=ns1" });
    expect(ns1.statusCode).toBe(200);
    expect(
      (ns1.json() as { items: Array<{ public_id: string }> }).items.map((item) => item.public_id),
    ).toEqual([bothSession.publicId, ns1Session.publicId]);

    const all = await app.inject({ method: "GET", url: "/v3/chat/sessions" });
    expect(
      (all.json() as { items: Array<{ public_id: string }> }).items.map((item) => item.public_id),
    ).toEqual([bothSession.publicId, ns2Session.publicId, ns1Session.publicId]);

    const combined = await app.inject({
      method: "GET",
      url: `/v3/chat/sessions?namespace_id=ns1&project_id=${project.publicId}`,
    });
    expect(
      (combined.json() as { items: Array<{ public_id: string }> }).items.map(
        (item) => item.public_id,
      ),
    ).toEqual([bothSession.publicId]);

    const missing = await app.inject({ method: "GET", url: "/v3/chat/sessions?namespace_id=nope" });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });

  it("filters sessions by mode for separate QA and direct chat histories", async () => {
    const { app, service } = appWith();
    const qa = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
      title: "qa",
    });
    const direct = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "direct",
      title: "direct",
    });
    const qaList = await app.inject({
      method: "GET",
      url: "/v3/chat/sessions?namespace_id=ns1&mode=forest",
    });
    expect(qaList.statusCode).toBe(200);
    expect(
      (qaList.json() as { items: Array<{ public_id: string; mode: string }> }).items.map(
        (item) => item.public_id,
      ),
    ).toEqual([qa.publicId]);
    const directList = await app.inject({
      method: "GET",
      url: "/v3/chat/sessions?namespace_id=ns1&mode=direct",
    });
    expect(directList.statusCode).toBe(200);
    expect(
      (
        directList.json() as {
          items: Array<{ public_id: string; mode: string }>;
        }
      ).items.map((item) => ({ id: item.public_id, mode: item.mode })),
    ).toEqual([{ id: direct.publicId, mode: "direct" }]);
    const invalid = await app.inject({
      method: "GET",
      url: "/v3/chat/sessions?mode=invalid",
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });

  it("requires read permission on the namespace filter", async () => {
    const spaces = {
      resolve: async () => [10],
      publicIds: async () => new Map([[10, "ns1"]]),
    };
    const { app } = appWith({
      spaces,
      authorizer: {
        require: async ({ namespaceId }) => {
          if (namespaceId === 10) {
            throw new AppError("forbidden", 403, "forbidden");
          }
        },
      },
    });
    const response = await app.inject({ method: "GET", url: "/v3/chat/sessions?namespace_id=ns1" });
    expect(response.statusCode).toBe(403);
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
