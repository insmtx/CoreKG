import {
  Agent,
  type AgentTool,
  type StreamFn,
} from "@mariozechner/pi-agent-core";
import {
  Type,
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type Model,
  type ToolCall as PiToolCall,
} from "@mariozechner/pi-ai";
import { AppError, type NamespacePluginGate } from "@corekg/framework";
import type { ChatReference } from "../domain/message.js";
import {
  recordAudit,
  type AgentToolAudit,
  type AgentToolRegistry,
} from "./agent-tools.js";
import type {
  AnswerInput,
  AnswerResult,
} from "./answer-service.js";
import type {
  AgentPluginConfigPort,
  ChatModelPort,
  ContextPort,
  ToolChatMessage,
  ToolSpec,
} from "./ports.js";

export interface PiAgentDeps {
  context: ContextPort;
  model: ChatModelPort;
  /** Gated extensions; only resolved when gate and config lookup are supplied. */
  toolRegistry?: AgentToolRegistry;
  pluginGate?: NamespacePluginGate;
  pluginConfigs?: AgentPluginConfigPort;
  audit?: AgentToolAudit;
  /** Wall-clock budget for the whole agent run. */
  timeoutMs?: number;
  maxToolCalls?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_TOOL_CALLS = 5;
const MAX_SEARCH_TOP_K = 10;

const AGENT_SYSTEM = [
  "你是知识库检索 Agent。",
  "需要事实、文档或知识库依据时，调用 search_knowledge 工具检索；可以分多次调用以拆解问题。",
  "最终回答必须依据检索到的资料，引用时在句末使用 [n]，编号来自工具结果；资料不足时如实说明。",
  "最终回答只输出正文，不要输出工具调用 JSON。",
].join("\n");

const AGENT_SYSTEM_WITH_WEB = [
  AGENT_SYSTEM,
  "如已提供 web_search 或 web_fetch 工具，可在需要外部信息时使用；网页信息需注明来源链接，且不能冒充知识库引用。",
].join("\n");

const PI_MODEL: Model<"openai-completions"> = {
  id: "corekg-gateway",
  name: "corekg-gateway",
  api: "openai-completions",
  provider: "corekg",
  baseUrl: "",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 8_192,
};

const searchParameters = Type.Object({
  query: Type.String({ minLength: 1, description: "要检索的问题或关键词" }),
});

const EMPTY_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** `agent` chat mode powered by Pi Agent Core, with knowledge search as a Pi tool. */
export class PiAgentAnswer {
  constructor(private readonly deps: PiAgentDeps) {}

  async run(input: AnswerInput, signal?: AbortSignal): Promise<AnswerResult> {
    if (isAborted(signal)) {
      throw abortError();
    }
    const chatTools = this.deps.model.chatTools;
    if (chatTools === undefined) {
      throw new AppError(
        "model_tool_calling_unavailable",
        501,
        "model_tool_calling_not_configured",
      );
    }

    const references = new Map<string, ChatReference>();
    const citationNumbers = new Map<string, number>();
    const degraded = new Set<string>();
    const maxToolCalls = this.deps.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
    let toolCalls = 0;
    let failure: unknown;
    const scope = {
      orgId: input.orgId,
      namespaceIds: input.namespaceIds,
      subject: input.subject,
    };
    const extensionTools =
      this.deps.toolRegistry === undefined ||
      this.deps.pluginGate === undefined ||
      this.deps.pluginConfigs === undefined
        ? []
        : await this.deps.toolRegistry.resolve({
            ...scope,
            gate: this.deps.pluginGate,
            configs: this.deps.pluginConfigs,
            ...(this.deps.audit === undefined ? {} : { audit: this.deps.audit }),
          });

    const searchTool: AgentTool<typeof searchParameters, { count: number }> = {
      name: "search_knowledge",
      label: "检索知识库",
      description:
        "检索当前知识库范围内与查询相关的文档片段。返回带 [n] 编号的资料，回答时用相同编号引用。",
      parameters: searchParameters,
      execute: async (_toolCallId, params, toolSignal) => {
        if (toolSignal?.aborted === true) {
          throw abortError();
        }
        try {
          const context = await this.deps.context.resolve({
            orgId: input.orgId,
            namespaceIds: input.namespaceIds,
            subject: input.subject,
            task: { type: "qa", subjects: [{ type: "query", name: params.query }] },
            topK: MAX_SEARCH_TOP_K,
          });
          for (const marker of context.degraded) {
            degraded.add(marker);
          }
          const lines: string[] = [];
          for (const item of context.items) {
            let number = citationNumbers.get(item.passagePublicId);
            if (number === undefined) {
              number = references.size + 1;
              citationNumbers.set(item.passagePublicId, number);
              const evidence = item.evidence[0];
              references.set(item.passagePublicId, {
                refPublicId: item.passagePublicId,
                passagePublicId: item.passagePublicId,
                documentPublicId: item.documentPublicId,
                documentVersionPublicId: item.documentVersionPublicId,
                type: evidence?.type ?? "document_passage",
                page: evidence?.page ?? null,
                blockId: evidence?.blockId ?? "",
              });
            }
            lines.push(`[${number}] ${item.content}`);
          }
          const text =
            lines.length === 0
              ? "未检索到相关资料。"
              : `检索结果（引用时使用 [n]）：\n\n${lines.join("\n\n")}`;
          await recordAudit(this.deps.audit, scope, "search_knowledge", null, "ok");
          return {
            content: [{ type: "text", text }],
            details: { count: lines.length },
          };
        } catch (error) {
          await recordAudit(
            this.deps.audit,
            scope,
            "search_knowledge",
            null,
            "error",
            error instanceof AppError ? error.code : "agent_tool_error",
          );
          throw error;
        }
      },
    };

    const model = this.deps.model;
    const streamFn: StreamFn = (_piModel, piContext, options) => {
      const stream = createAssistantMessageEventStream();
      void (async () => {
        try {
          const result = await chatTools.call(model, {
            orgId: input.orgId,
            scene: "qa",
            systemPrompt: piContext.systemPrompt ?? "",
            messages: toToolMessages(piContext),
            tools: toToolSpecs(piContext),
            ...(options?.signal === undefined ? {} : { signal: options.signal }),
          });
          const final = assistantOf(
            result.content,
            result.toolCalls,
            result.tokensIn,
            result.tokensOut,
          );
          const reason: "toolUse" | "stop" =
            result.toolCalls.length > 0 ? "toolUse" : "stop";
          const partial: AssistantMessage = { ...final, content: [], stopReason: "stop" };
          stream.push({ type: "start", partial });
          stream.push({
            type: "done",
            reason,
            message: { ...final, stopReason: reason },
          });
          stream.end({ ...final, stopReason: reason });
        } catch (error) {
          failure = error;
          const aborted = options?.signal?.aborted === true;
          const failed: AssistantMessage = {
            role: "assistant",
            content: [],
            api: PI_MODEL.api,
            provider: PI_MODEL.provider,
            model: PI_MODEL.id,
            usage: EMPTY_USAGE,
            stopReason: aborted ? "aborted" : "error",
            errorMessage: error instanceof Error ? error.message : String(error),
            timestamp: Date.now(),
          };
          stream.push({
            type: "error",
            reason: aborted ? "aborted" : "error",
            error: failed,
          });
          stream.end(failed);
        }
      })();
      return stream;
    };

    const tools = [searchTool, ...extensionTools];
    const hasWebTools = extensionTools.some(
      (tool) => tool.name === "web_search" || tool.name === "web_fetch",
    );
    const agent = new Agent({
      initialState: {
        systemPrompt: hasWebTools ? AGENT_SYSTEM_WITH_WEB : AGENT_SYSTEM,
        model: PI_MODEL,
        tools,
      },
      streamFn,
      toolExecution: "sequential",
      beforeToolCall: async ({ toolCall }) => {
        if (!tools.some((tool) => tool.name === toolCall.name)) {
          return undefined;
        }
        if (toolCalls >= maxToolCalls) {
          return {
            block: true,
            reason:
              toolCall.name === "search_knowledge"
                ? "检索次数已达上限，请依据已有资料回答。"
                : "工具调用次数已达上限，请依据已有信息回答。",
          };
        }
        toolCalls += 1;
        return undefined;
      },
    });

    const timeout = this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const combined =
      signal === undefined
        ? AbortSignal.timeout(timeout)
        : AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    const onAbort = () => agent.abort();
    combined.addEventListener("abort", onAbort, { once: true });

    try {
      await agent.prompt(input.question);
    } finally {
      combined.removeEventListener("abort", onAbort);
    }

    if (isAborted(signal)) {
      throw abortError();
    }
    if (combined.aborted) {
      throw new AppError("agent_timeout", 504, "agent_timeout");
    }

    const assistants = agent.state.messages.filter(
      (message): message is AssistantMessage => message.role === "assistant",
    );
    const last = assistants.at(-1);
    if (last === undefined) {
      throw new AppError("agent_failed", 502, "agent_returned_no_message");
    }
    if (last.stopReason === "error" || last.stopReason === "aborted") {
      if (failure !== undefined) {
        throw failure;
      }
      throw new AppError("agent_failed", 502, last.errorMessage ?? "agent_failed");
    }

    let tokensIn = 0;
    let tokensOut = 0;
    for (const message of assistants) {
      tokensIn += message.usage.input;
      tokensOut += message.usage.output;
    }
    return {
      content: textOf(last.content),
      tokensIn,
      tokensOut,
      references: [...references.values()],
      degraded: [...degraded],
    };
  }
}

function toToolMessages(context: Context): ToolChatMessage[] {
  const messages: ToolChatMessage[] = [];
  for (const message of context.messages) {
    if (message.role === "user") {
      messages.push({ role: "user", content: textOf(message.content) });
      continue;
    }
    if (message.role === "assistant") {
      const toolCalls = message.content
        .filter((block): block is PiToolCall => block.type === "toolCall")
        .map((call) => ({
          id: call.id,
          name: call.name,
          arguments: call.arguments as Record<string, unknown>,
        }));
      messages.push({
        role: "assistant",
        content: textOf(message.content),
        ...(toolCalls.length === 0 ? {} : { toolCalls }),
      });
      continue;
    }
    messages.push({
      role: "tool",
      content: textOf(message.content),
      toolCallId: message.toolCallId,
      toolName: message.toolName,
    });
  }
  return messages;
}

function toToolSpecs(context: Context): ToolSpec[] {
  return (context.tools ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as unknown as Record<string, unknown>,
  }));
}

function assistantOf(
  content: string,
  toolCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>,
  tokensIn: number,
  tokensOut: number,
): AssistantMessage {
  const blocks: AssistantMessage["content"] = [];
  if (content !== "") {
    blocks.push({ type: "text", text: content });
  }
  for (const call of toolCalls) {
    blocks.push({
      type: "toolCall",
      id: call.id,
      name: call.name,
      arguments: call.arguments,
    });
  }
  return {
    role: "assistant",
    content: blocks,
    api: PI_MODEL.api,
    provider: PI_MODEL.provider,
    model: PI_MODEL.id,
    usage: {
      input: tokensIn,
      output: tokensOut,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: tokensIn + tokensOut,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
    timestamp: Date.now(),
  };
}

function textOf(content: string | readonly unknown[]): string {
  if (typeof content === "string") {
    return content;
  }
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string",
    )
    .map((block) => block.text)
    .join("");
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}
