import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { registerChatRoutes } from "../src/interfaces/chat.routes.js";
import { serviceWith } from "./support/chat-fixture.js";
import { fakeExcel } from "./support/fake-excel.js";
import { FakeChatModel } from "./support/fake-model.js";

const config = {
  service: "chat-projects-test",
  host: "127.0.0.1",
  port: 0,
  env: "test" as const,
  logLevel: "silent" as const,
};

function serverWith() {
  const { service, repository } = serviceWith(new FakeChatModel());
  const server = createServer(config);
  registerChatRoutes(server, {
    service,
    repository,
    tables: fakeExcel.tables,
    authenticator: {
      async authenticate() {},
      principalOf: () => ({ kind: "user", userId: 2, orgId: 1 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) => publicIds.map(() => 10),
      publicIds: async () => new Map([[10, "Ss1"]]),
    },
    authorizer: { require: async () => undefined },
  });
  return { server, repository };
}

describe("chat projects", () => {
  it("creates a project, groups a session and moves it back out", async () => {
    const { server } = serverWith();

    const created = await server.inject({
      method: "POST",
      url: "/v3/chat/projects",
      payload: { name: "Renewal" },
    });
    expect(created.statusCode).toBe(200);
    const projectId = created.json().public_id as string;

    const session = await server.inject({
      method: "POST",
      url: "/v3/chat/sessions",
      payload: { space_public_ids: ["Ss1"], project_public_id: projectId },
    });
    expect(session.statusCode).toBe(200);
    const sessionId = session.json().public_id as string;

    const grouped = await server.inject({
      method: "GET",
      url: `/v3/chat/sessions?project_id=${encodeURIComponent(projectId)}`,
    });
    expect(grouped.json().items.map((item: { public_id: string }) => item.public_id)).toEqual([
      sessionId,
    ]);

    const detail = await server.inject({
      method: "GET",
      url: `/v3/chat/projects/${encodeURIComponent(projectId)}`,
    });
    expect(detail.json()).toMatchObject({ name: "Renewal", space_public_ids: ["Ss1"] });

    expect(
      (
        await server.inject({
          method: "POST",
          url: `/v3/chat/sessions/${encodeURIComponent(sessionId)}/move`,
          payload: { project_public_id: null },
        })
      ).statusCode,
    ).toBe(204);

    const after = await server.inject({
      method: "GET",
      url: `/v3/chat/sessions?project_id=${encodeURIComponent(projectId)}`,
    });
    expect(after.json().items).toEqual([]);
    const ungrouped = await server.inject({
      method: "GET",
      url: "/v3/chat/sessions?project_id=none",
    });
    expect(ungrouped.json().items.map((item: { public_id: string }) => item.public_id)).toContain(
      sessionId,
    );

    await server.close();
  });

  it("accepts namespace_ids when creating a session", async () => {
    const { server } = serverWith();
    const response = await server.inject({
      method: "POST",
      url: "/v3/chat/sessions",
      payload: { namespace_ids: ["Ss1"] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      namespace_ids: ["Ss1"],
      space_public_ids: ["Ss1"],
    });
    await server.close();
  });

  it("rejects unknown projects and keeps projects private to their owner", async () => {
    const { server, repository } = serverWith();

    const unknown = await server.inject({
      method: "POST",
      url: "/v3/chat/sessions",
      payload: { space_public_ids: ["Ss1"], project_public_id: "missing" },
    });
    expect(unknown.statusCode).toBe(404);

    const foreign = await repository.createProject({ orgId: 1, userId: 9, name: "Other" });
    const hidden = await server.inject({
      method: "GET",
      url: `/v3/chat/projects/${encodeURIComponent(foreign.publicId)}`,
    });
    expect(hidden.statusCode).toBe(404);
    const blocked = await server.inject({
      method: "GET",
      url: `/v3/chat/sessions?project_id=${encodeURIComponent(foreign.publicId)}`,
    });
    expect(blocked.statusCode).toBe(404);

    await server.close();
  });

  it("renames and deletes a project, keeping or deleting its sessions", async () => {
    const { server } = serverWith();
    const project = (
      await server.inject({
        method: "POST",
        url: "/v3/chat/projects",
        payload: { name: "Temp" },
      })
    ).json();
    const session = (
      await server.inject({
        method: "POST",
        url: "/v3/chat/sessions",
        payload: { space_public_ids: ["Ss1"], project_public_id: project.public_id },
      })
    ).json();

    const renamed = await server.inject({
      method: "PATCH",
      url: `/v3/chat/projects/${encodeURIComponent(project.public_id)}`,
      payload: { name: "Renamed" },
    });
    expect(renamed.json().name).toBe("Renamed");

    expect(
      (
        await server.inject({
          method: "DELETE",
          url: `/v3/chat/projects/${encodeURIComponent(project.public_id)}?move_to_free=true`,
        })
      ).statusCode,
    ).toBe(204);
    const kept = await server.inject({
      method: "GET",
      url: `/v3/chat/sessions/${encodeURIComponent(session.public_id)}`,
    });
    expect(kept.statusCode).toBe(200);

    await server.close();
  });
});
