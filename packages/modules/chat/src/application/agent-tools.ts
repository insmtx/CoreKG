import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import { AppError, type NamespacePluginGate } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import {
  WEB_FETCH_PLUGIN_KEY,
  WEB_SEARCH_PLUGIN_KEY,
} from "../domain/agent-tool-keys.js";
import type { AgentPluginConfigPort, AgentWebToolsPort } from "./ports.js";

export interface AgentToolScope {
  orgId: Id;
  namespaceIds: Id[];
  subject: { type: "user" | "api_key"; id: Id };
}

export interface AgentToolAuditEvent {
  orgId: Id;
  namespaceIds: Id[];
  subject: { type: "user" | "api_key"; id: Id };
  tool: string;
  pluginKey: string | null;
  outcome: "ok" | "error";
  errorCode?: string;
}

export type AgentToolAudit = (event: AgentToolAuditEvent) => void | Promise<void>;

export interface AgentToolExtensionContext extends AgentToolScope {
  config: unknown;
}

/** A gated tool extension; every extension names the plugin key that enables it. */
export interface AgentToolExtension {
  readonly name: string;
  readonly pluginKey: string;
  create(context: AgentToolExtensionContext): AgentTool;
}

export interface AgentToolResolveInput extends AgentToolScope {
  gate: NamespacePluginGate;
  configs: AgentPluginConfigPort;
  audit?: AgentToolAudit;
}

export class AgentToolRegistry {
  private readonly extensions = new Map<string, AgentToolExtension>();

  constructor(extensions: readonly AgentToolExtension[] = []) {
    for (const extension of extensions) {
      this.register(extension);
    }
  }

  register(extension: AgentToolExtension): void {
    if (extension.name.trim() === "" || extension.pluginKey.trim() === "") {
      throw new Error("agent tool extension requires name and pluginKey");
    }
    if (this.extensions.has(extension.name)) {
      throw new Error(`duplicate agent tool: ${extension.name}`);
    }
    this.extensions.set(extension.name, extension);
  }

  list(): readonly AgentToolExtension[] {
    return [...this.extensions.values()];
  }

  /**
   * A tool is visible only when its plugin is enabled in every namespace in
   * scope; config comes from the first namespace. Extensions cannot skip the gate.
   */
  async resolve(input: AgentToolResolveInput): Promise<AgentTool[]> {
    if (input.namespaceIds.length === 0) {
      return [];
    }
    const firstNamespace = input.namespaceIds[0]!;
    const enabledByKey = new Map<string, boolean>();
    const tools: AgentTool[] = [];

    for (const extension of this.list()) {
      let enabled = enabledByKey.get(extension.pluginKey);
      if (enabled === undefined) {
        enabled = true;
        for (const namespaceId of input.namespaceIds) {
          if (!(await input.gate.isEnabled(namespaceId, extension.pluginKey))) {
            enabled = false;
            break;
          }
        }
        enabledByKey.set(extension.pluginKey, enabled);
      }
      if (!enabled) {
        continue;
      }
      const row = await input.configs.findActive({
        orgId: input.orgId,
        namespaceId: firstNamespace,
        pluginKey: extension.pluginKey,
      });
      const tool = extension.create({
        orgId: input.orgId,
        namespaceIds: input.namespaceIds,
        subject: input.subject,
        config: row?.config ?? {},
      });
      tools.push(withAudit(tool, input, extension.pluginKey));
    }
    return tools;
  }
}

export function createDefaultAgentToolRegistry(web: AgentWebToolsPort): AgentToolRegistry {
  return new AgentToolRegistry([webSearchExtension(web), webFetchExtension(web)]);
}

const searchParameters = Type.Object({
  query: Type.String({ minLength: 1, maxLength: 256, description: "搜索关键词或问题" }),
});

const fetchParameters = Type.Object({
  url: Type.String({
    minLength: 1,
    maxLength: 2048,
    description: "要抓取的公开 http(s) 页面地址",
  }),
});

export function webSearchExtension(web: AgentWebToolsPort): AgentToolExtension {
  return {
    name: "web_search",
    pluginKey: WEB_SEARCH_PLUGIN_KEY,
    create(context) {
      const tool: AgentTool<typeof searchParameters, { count: number }> = {
        name: "web_search",
        label: "网页搜索",
        description: "调用已配置的搜索服务检索公开网页，返回标题、链接和摘要。",
        parameters: searchParameters,
        execute: async (_toolCallId, params, signal) => {
          if (signal?.aborted === true) {
            throw abortError();
          }
          const result = await web.search({
            query: params.query,
            config: context.config,
            ...(signal === undefined ? {} : { signal }),
          });
          const lines = result.results.map(
            (item, index) =>
              `[${index + 1}] ${item.title}\n${item.url}\n${item.snippet}`.trim(),
          );
          return {
            content: [
              {
                type: "text",
                text:
                  lines.length === 0
                    ? "未找到网页结果。"
                    : `网页搜索结果（引用时注明链接）：\n\n${lines.join("\n\n")}`,
              },
            ],
            details: { count: lines.length },
          };
        },
      };
      return tool;
    },
  };
}

export function webFetchExtension(web: AgentWebToolsPort): AgentToolExtension {
  return {
    name: "web_fetch",
    pluginKey: WEB_FETCH_PLUGIN_KEY,
    create(context) {
      const tool: AgentTool<typeof fetchParameters, { truncated: boolean }> = {
        name: "web_fetch",
        label: "抓取网页",
        description:
          "抓取一个公开 http(s) 网页并返回有大小上限的正文；私有、本地和元数据地址会被拒绝。",
        parameters: fetchParameters,
        execute: async (_toolCallId, params, signal) => {
          if (signal?.aborted === true) {
            throw abortError();
          }
          const result = await web.fetch({
            url: params.url,
            config: context.config,
            ...(signal === undefined ? {} : { signal }),
          });
          const title = result.title === "" ? "" : ` · ${result.title}`;
          const suffix = result.truncated ? "（已截断）" : "";
          return {
            content: [
              {
                type: "text",
                text: `网页内容（${result.url}${title}）${suffix}：\n\n${result.text}`,
              },
            ],
            details: { truncated: result.truncated },
          };
        },
      };
      return tool;
    },
  };
}

function withAudit(
  tool: AgentTool,
  input: AgentToolResolveInput,
  pluginKey: string,
): AgentTool {
  const execute = tool.execute;
  return {
    ...tool,
    execute: async (toolCallId, params, signal, onUpdate) => {
      try {
        const result = await execute(toolCallId, params, signal, onUpdate);
        await recordAudit(input.audit, input, tool.name, pluginKey, "ok");
        return result;
      } catch (error) {
        await recordAudit(input.audit, input, tool.name, pluginKey, "error", errorCodeOf(error));
        throw error;
      }
    },
  };
}

export async function recordAudit(
  audit: AgentToolAudit | undefined,
  scope: AgentToolScope,
  tool: string,
  pluginKey: string | null,
  outcome: "ok" | "error",
  errorCode?: string,
): Promise<void> {
  if (audit === undefined) {
    return;
  }
  try {
    await audit({
      orgId: scope.orgId,
      namespaceIds: scope.namespaceIds,
      subject: scope.subject,
      tool,
      pluginKey,
      outcome,
      ...(errorCode === undefined ? {} : { errorCode }),
    });
  } catch {
    // Auditing must not turn a completed tool call into a failed one.
  }
}

function errorCodeOf(error: unknown): string {
  if (error instanceof AppError) {
    return error.code;
  }
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return "agent_tool_error";
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}
