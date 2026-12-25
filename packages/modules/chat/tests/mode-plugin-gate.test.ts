import { describe, expect, it } from "vitest";
import { AppError, type NamespacePluginGate } from "@corekg/framework";
import {
  chatAgentManifest,
  chatForestAgentManifest,
  chatQaManifest,
  chatManifests,
} from "../src/plugins/chat-plugins.js";
import { FakeChatModel } from "./support/fake-model.js";
import { serviceWith } from "./support/chat-fixture.js";
import { graphWith } from "./support/fake-graph.js";

function mutableGate(disabled: string[] = []) {
  const keys = new Set(disabled);
  const gate: NamespacePluginGate = {
    isEnabled: async (namespaceId, key) => !keys.has(`${namespaceId}:${key}`),
    isAnyEnabled: async (namespaceId, candidates) =>
      candidates.some((key) => !keys.has(`${namespaceId}:${key}`)),
    requireEnabled: async (namespaceId, key) => {
      if (keys.has(`${namespaceId}:${key}`)) {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      }
    },
  };
  return {
    gate,
    disable(namespaceId: number, key: string) {
      keys.add(`${namespaceId}:${key}`);
    },
    enable(namespaceId: number, key: string) {
      keys.delete(`${namespaceId}:${key}`);
    },
  };
}

describe("chat capability manifests", () => {
  it("declares all chat modes as default-enabled capabilities", () => {
    expect(chatManifests.map((manifest) => manifest.key)).toEqual([
      "chat.qa",
      "chat.forest_agent",
      "chat.agent",
      "tool.web_search",
      "tool.web_fetch",
    ]);
    for (const manifest of [
      chatQaManifest,
          chatForestAgentManifest,
      chatAgentManifest,
    ]) {
      expect(manifest.version).toBe("1.0.0");
      expect(manifest.kinds).toEqual(["capability"]);
      expect(manifest.resourceTypes).toEqual(["chat_mode"]);
      expect(manifest.defaultEnabled).toBe(true);
      expect(manifest.configSchema.safeParse({}).success).toBe(true);
      expect(manifest.configSchema.safeParse({ extra: 1 }).success).toBe(false);
    }
  });
});

describe("chat mode plugin gating", () => {
  it("rejects graph sessions when semantic.graph is disabled", async () => {
    const { gate } = mutableGate(["10:semantic.graph"]);
    const { service } = serviceWith(new FakeChatModel(), undefined, gate);
    await expect(
      service.createSession({
        orgId: 1,
        userId: 2,
        namespaceIds: [10],
        mode: "graph",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:semantic.graph",
    });
  });

  it("blocks an existing graph session before writing messages, then answers when enabled", async () => {
    const control = mutableGate();
    const { service, repository } = serviceWith(
      new FakeChatModel({ reply: "14 天[1]" }),
      undefined,
      control.gate,
      graphWith(),
    );
    const session = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "graph",
    });

    control.disable(10, "semantic.graph");
    await expect(
      service.ask({ orgId: 1, userId: 2, sessionId: session.id, question: "hi" }),
    ).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:semantic.graph",
    });
    expect(repository.messages).toHaveLength(0);

    control.enable(10, "semantic.graph");
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
    });
    expect(answer.status).toBe("completed");
    expect(answer.references.map((reference) => reference.refPublicId)).toContain("ev1");
  });

  it("blocks forest_agent when chat.forest_agent is disabled and allows it when enabled", async () => {
    const control = mutableGate(["10:chat.forest_agent"]);
    const { service } = serviceWith(new FakeChatModel(), undefined, control.gate);
    const input = {
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest_agent" as const,
    };
    await expect(service.createSession(input)).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:chat.forest_agent",
    });

    control.enable(10, "chat.forest_agent");
    const session = await service.createSession(input);
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: session.id,
      question: "hi",
    });
    expect(answer.content).toBe("answer[1]");
  });

  it("blocks agent mode per namespace for both sessions and stateless answers", async () => {
    const control = mutableGate(["10:chat.agent"]);
    const { service } = serviceWith(new FakeChatModel(), undefined, control.gate);
    await expect(
      service.createSession({
        orgId: 1,
        userId: 2,
        namespaceIds: [10, 11],
        mode: "agent",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:chat.agent",
    });
    await expect(
      service.answerOnce({
        orgId: 1,
        subjectId: 2,
        subjectType: "user",
        namespaceIds: [10],
        question: "hi",
        mode: "agent",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:chat.agent",
    });

    control.enable(10, "chat.agent");
    const result = await service.answerOnce({
      orgId: 1,
      subjectId: 2,
      subjectType: "user",
      namespaceIds: [10],
      question: "hi",
      mode: "agent",
    });
    expect(result.content).toBe("answer[1]");
  });

  it("gates forest mode on chat.qa", async () => {
    const control = mutableGate(["10:chat.qa"]);
    const { service } = serviceWith(new FakeChatModel(), undefined, control.gate);
    await expect(
      service.createSession({
        orgId: 1,
        userId: 2,
        namespaceIds: [10],
        mode: "forest",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:chat.qa",
    });

    control.enable(10, "chat.qa");
    const forest = await service.createSession({
      orgId: 1,
      userId: 2,
      namespaceIds: [10],
      mode: "forest",
    });
    const { answer } = await service.ask({
      orgId: 1,
      userId: 2,
      sessionId: forest.id,
      question: "hi",
    });
    expect(answer.content).toBe("answer[1]");
  });

  it("gates excel mode on document.excel independently of chat.qa", async () => {
    const control = mutableGate(["10:document.excel"]);
    const { service } = serviceWith(new FakeChatModel(), undefined, control.gate);
    await expect(
      service.createSession({
        orgId: 1,
        userId: 2,
        namespaceIds: [10],
        mode: "excel",
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "plugin_disabled",
      message: "plugin_disabled:document.excel",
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
    expect(answer.content).toBe("answer[1]");
  });
});
