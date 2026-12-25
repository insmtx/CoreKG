import { describe, expect, it } from "vitest";
import {
  AppError,
  configSecretError,
  createPluginCatalog,
  type NamespacePluginGate,
} from "@corekg/framework";
import {
  AgentToolRegistry,
  PiAgentAnswer,
  chatManifests,
  createDefaultAgentToolRegistry,
  type AgentPluginConfigPort,
  type AgentToolAuditEvent,
  type AgentWebToolsPort,
  WEB_FETCH_PLUGIN_KEY,
  WEB_SEARCH_PLUGIN_KEY,
} from "../src/index.js";
import { FakeChatModel } from "./support/fake-model.js";
import { contextWith } from "./support/chat-fixture.js";

const input = {
  orgId: 1,
  namespaceId: 10,
  subject: { type: "user" as const, id: 2 },
  question: "查一下外部资料",
};

function gateOf(enabled: (namespaceId: number, pluginKey: string) => boolean): NamespacePluginGate {
  const isEnabled = async (namespaceId: number, pluginKey: string): Promise<boolean> =>
    enabled(namespaceId, pluginKey);
  return {
    isEnabled,
    async isAnyEnabled(namespaceId, pluginKeys) {
      for (const key of pluginKeys) {
        if (await isEnabled(namespaceId, key)) return true;
      }
      return false;
    },
    async requireEnabled(namespaceId, pluginKey) {
      if (!(await isEnabled(namespaceId, pluginKey))) {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${pluginKey}`);
      }
    },
  };
}

function configsOf(
  records: Record<string, { namespaceId: number; config: unknown }[]> = {},
): AgentPluginConfigPort {
  return {
    async findActive({ namespaceId, pluginKey }) {
      return records[pluginKey]
        ?.filter((record) => record.namespaceId === namespaceId)
        .map((record) => ({ config: record.config }))[0];
    },
  };
}

function webToolsOf(overrides: Partial<AgentWebToolsPort> = {}): AgentWebToolsPort {
  return {
    async search() {
      return {
        results: [
          { title: "Example", url: "https://example.com/a", snippet: "result snippet" },
        ],
      };
    },
    async fetch({ url }) {
      return { url, title: "Example page", text: "fetched body", truncated: false };
    },
    ...overrides,
  };
}

describe("web agent tool extensions", () => {
  it("declares default-off capability manifests accepted by the plugin catalog", () => {
    const catalog = createPluginCatalog(chatManifests);
    expect(catalog.list().map((manifest) => manifest.key)).toEqual([
      "chat.qa",
      "chat.forest_agent",
      "chat.agent",
      WEB_SEARCH_PLUGIN_KEY,
      WEB_FETCH_PLUGIN_KEY,
    ]);
    expect(catalog.getByKey(WEB_SEARCH_PLUGIN_KEY)).toMatchObject({
      kinds: ["capability"],
      defaultEnabled: false,
      secretRefs: ["api_key_ref"],
    });
    expect(catalog.getByKey(WEB_FETCH_PLUGIN_KEY)).toMatchObject({
      kinds: ["capability"],
      defaultEnabled: false,
    });
    const search = catalog.getByKey(WEB_SEARCH_PLUGIN_KEY)!;
    expect(
      search.configSchema.safeParse({
        endpoint: "https://search.example/v1",
        api_key_ref: "SOURCE_SEARCH_KEY",
        max_results: 3,
      }).success,
    ).toBe(true);
    expect(search.configSchema.safeParse({ api_key: "literal" }).success).toBe(false);
    expect(configSecretError({ api_key_ref: "SOURCE_SEARCH_KEY" })).toBeUndefined();
  });

  it("resolves registered extensions only when every namespace enables the plugin", async () => {
    const seen: string[] = [];
    const model = new FakeChatModel({
      toolReplies: [
        { toolCalls: [{ id: "call-1", name: "web_search", arguments: { query: "q" } }] },
        { toolCalls: [{ id: "call-2", name: "web_fetch", arguments: { url: "https://example.com/a" } }] },
        { content: "done" },
      ],
    });
    const web = webToolsOf({
      async search({ config }) {
        seen.push(`search:${JSON.stringify(config)}`);
        return {
          results: [{ title: "T", url: "https://example.com/a", snippet: "S" }],
        };
      },
      async fetch({ url }) {
        seen.push(`fetch:${url}`);
        return { url, title: "T", text: "body", truncated: false };
      },
    });
    const auditEvents: AgentToolAuditEvent[] = [];
    const agent = new PiAgentAnswer({
      context: contextWith(),
      model,
      toolRegistry: createDefaultAgentToolRegistry(web),
      pluginGate: gateOf(() => true),
      pluginConfigs: configsOf({
        [WEB_SEARCH_PLUGIN_KEY]: [
          { namespaceId: 10, config: { endpoint: "https://search.example/v1" } },
        ],
      }),
      audit: (event) => {
        auditEvents.push(event);
      },
    });

    const result = await agent.run(input);

    expect(result.content).toBe("done");
    expect(model.toolCalls[0]!.tools.map((tool) => tool.name)).toEqual([
      "search_knowledge",
      "web_search",
      "web_fetch",
    ]);
    expect(seen).toEqual([
      'search:{"endpoint":"https://search.example/v1"}',
      "fetch:https://example.com/a",
    ]);
    const searchMessage = model.toolCalls[1]!.messages.find(
      (message) => message.role === "tool" && message.toolName === "web_search",
    );
    expect(searchMessage?.content).toContain("[1] T\nhttps://example.com/a\nS");
    const fetchMessage = model.toolCalls[2]!.messages.find(
      (message) => message.role === "tool" && message.toolName === "web_fetch",
    );
    expect(fetchMessage?.content).toContain("body");
    expect(fetchMessage?.content).toContain("https://example.com/a");
    expect(auditEvents.filter((event) => event.pluginKey !== null)).toEqual([
      {
        orgId: 1,
        namespaceId: 10,
        subject: { type: "user", id: 2 },
        tool: "web_search",
        pluginKey: WEB_SEARCH_PLUGIN_KEY,
        outcome: "ok",
      },
      {
        orgId: 1,
        namespaceId: 10,
        subject: { type: "user", id: 2 },
        tool: "web_fetch",
        pluginKey: WEB_FETCH_PLUGIN_KEY,
        outcome: "ok",
      },
    ]);
  });

  it("omits a tool when the session namespace disables it", async () => {
    const model = new FakeChatModel({ toolReplies: [{ content: "ok" }] });
    const agent = new PiAgentAnswer({
      context: contextWith(),
      model,
      toolRegistry: createDefaultAgentToolRegistry(webToolsOf()),
      pluginGate: gateOf((namespaceId, key) => {
        if (key === WEB_SEARCH_PLUGIN_KEY) return namespaceId === 10;
        return true;
      }),
      pluginConfigs: configsOf(),
    });

    await agent.run({ ...input, namespaceId: 11 });

    expect(model.toolCalls[0]!.tools.map((tool) => tool.name)).toEqual([
      "search_knowledge",
      "web_fetch",
    ]);
  });

  it("returns tool errors to the model and records error audits", async () => {
    const model = new FakeChatModel({
      toolReplies: [
        { toolCalls: [{ id: "call-1", name: "web_search", arguments: { query: "q" } }] },
        { content: "说明工具不可用" },
      ],
    });
    const auditEvents: AgentToolAuditEvent[] = [];
    const agent = new PiAgentAnswer({
      context: contextWith(),
      model,
      toolRegistry: createDefaultAgentToolRegistry(
        webToolsOf({
          async search() {
            throw new AppError("web_search_not_configured", 400, "web_search_not_configured");
          },
        }),
      ),
      pluginGate: gateOf((_namespaceId, key) => key === WEB_SEARCH_PLUGIN_KEY),
      pluginConfigs: configsOf(),
      audit: (event) => {
        auditEvents.push(event);
      },
    });

    const result = await agent.run(input);

    expect(result.content).toBe("说明工具不可用");
    const toolMessage = model.toolCalls[1]!.messages.find((message) => message.role === "tool");
    expect(toolMessage?.content).toContain("web_search_not_configured");
    const webAudit = auditEvents.find((event) => event.tool === "web_search");
    expect(webAudit).toMatchObject({
      outcome: "error",
      errorCode: "web_search_not_configured",
    });
  });

  it("counts extension calls against the shared tool-call budget", async () => {
    const model = new FakeChatModel({
      toolReplies: [
        { toolCalls: [{ id: "call-1", name: "web_fetch", arguments: { url: "https://example.com/a" } }] },
        { toolCalls: [{ id: "call-2", name: "web_fetch", arguments: { url: "https://example.com/b" } }] },
        { content: "停止调用" },
      ],
    });
    const agent = new PiAgentAnswer({
      context: contextWith(),
      model,
      maxToolCalls: 1,
      toolRegistry: createDefaultAgentToolRegistry(webToolsOf()),
      pluginGate: gateOf((_namespaceId, key) => key === WEB_FETCH_PLUGIN_KEY),
      pluginConfigs: configsOf(),
    });

    await agent.run(input);

    const toolMessages = model.toolCalls[2]!.messages.filter((message) => message.role === "tool");
    expect(toolMessages).toHaveLength(2);
    expect(toolMessages[1]?.content).toContain("工具调用次数已达上限");
  });

  it("rejects duplicate extension names and supports custom registry registration", () => {
    const registry = new AgentToolRegistry([
      {
        name: "custom",
        pluginKey: "tool.custom",
        create: () => {
          throw new Error("not called");
        },
      },
    ]);
    expect(registry.list().map((extension) => extension.name)).toEqual(["custom"]);
    expect(
      () =>
        registry.register({
          name: "custom",
          pluginKey: "tool.custom",
          create: () => {
            throw new Error("not called");
          },
        }),
    ).toThrow(/duplicate agent tool/);
  });
});
