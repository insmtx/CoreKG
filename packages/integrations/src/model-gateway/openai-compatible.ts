import type {
  ChatMessage,
  ChatResult,
  ChatStreamChunk,
  ModelDriver,
  ModelSettings,
  RankedDocument,
  ToolCall,
  ToolChatMessage,
  ToolChatResult,
  ToolSpec,
} from "./types.js";

export interface OpenAiCompatibleOptions {
  /** Applies to a single upstream call, including body download. */
  timeoutMs?: number;
}

export class ModelDriverError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ModelDriverError";
  }
}

interface ChatResponse {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface ChatStreamResponse {
  choices?: Array<{ delta?: { content?: string } }>;
  usage?: { completion_tokens?: number };
}

interface ChatToolsResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: unknown };
      }>;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface EmbeddingsResponse {
  data?: Array<{ index: number; embedding?: number[] }>;
}

interface RerankResponse {
  results?: Array<{ index: number; score?: number; relevance_score?: number }>;
}

const SETTINGS_ALIASES: Record<string, string> = {
  topP: "top_p",
  frequencyPenalty: "frequency_penalty",
  presencePenalty: "presence_penalty",
};
const RESERVED_SETTINGS = new Set([
  "model",
  "messages",
  "tools",
  "stream",
  "input",
  "query",
  "documents",
  "top_n",
]);

function settingsPayload(settings: ModelSettings | undefined): Record<string, unknown> {
  if (settings === undefined) return {};
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined) continue;
    const mapped = SETTINGS_ALIASES[key] ?? key;
    if (RESERVED_SETTINGS.has(mapped)) continue;
    payload[mapped] = value;
  }
  return payload;
}

/**
 * OpenAI-compatible chat/embeddings plus the Cohere/Jina style /rerank.
 * Request bodies and keys are never logged.
 */
export class OpenAiCompatibleDriver implements ModelDriver {
  private readonly timeoutMs: number;

  constructor(options: OpenAiCompatibleOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async chat(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    enableThinking?: boolean;
    signal?: AbortSignal;
  }): Promise<ChatResult> {
    const data = await this.post<ChatResponse>(
      input.baseUrl,
      "/chat/completions",
      input.apiKey,
      {
        ...settingsPayload(input.settings),
        ...(input.enableThinking === false ? { enable_thinking: false } : {}),
        model: input.model,
        messages: input.messages,
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
        ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
      },
      input.signal,
    );
    const choice = data.choices?.[0];
    if (choice === undefined) {
      throw new ModelDriverError("model returned no choices", true);
    }
    return {
      content: choice.message?.content ?? "",
      tokensIn: data.usage?.prompt_tokens ?? 0,
      tokensOut: data.usage?.completion_tokens ?? 0,
    };
  }

  async chatTools(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    signal?: AbortSignal;
  }): Promise<ToolChatResult> {
    const data = await this.post<ChatToolsResponse>(
      input.baseUrl,
      "/chat/completions",
      input.apiKey,
      {
        ...settingsPayload(input.settings),
        model: input.model,
        messages: input.messages.map(toolMessageBody),
        tools: input.tools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
        tool_choice: "auto",
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
        ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
      },
      input.signal,
    );
    const message = data.choices?.[0]?.message;
    if (message === undefined) {
      throw new ModelDriverError("model returned no choices", true);
    }
    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((call, index) => {
      const name = call.function?.name;
      if (typeof name !== "string" || name === "") {
        throw new ModelDriverError("model returned a tool call without a name", true);
      }
      return {
        id: call.id ?? `call_${index}`,
        name,
        arguments: parseToolArguments(call.function?.arguments),
      };
    });
    return {
      content: typeof message.content === "string" ? message.content : "",
      toolCalls,
      tokensIn: data.usage?.prompt_tokens ?? 0,
      tokensOut: data.usage?.completion_tokens ?? 0,
    };
  }

  // shortcut: no idle timeout on streams; a hung upstream ends only when the
  // caller aborts. Add a per-chunk timer if providers start stalling.
  async *chatStream(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    enableThinking?: boolean;
    signal?: AbortSignal;
  }): AsyncGenerator<ChatStreamChunk> {
    const url = `${input.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${input.apiKey}`,
        },
        body: JSON.stringify({
          ...settingsPayload(input.settings),
          ...(input.enableThinking === false ? { enable_thinking: false } : {}),
          model: input.model,
          messages: input.messages,
          stream: true,
          ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
          ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
        }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
    } catch (error) {
      throw new ModelDriverError(`model request failed: ${messageOf(error)}`, true);
    }
    if (!response.ok) {
      throw new ModelDriverError(
        `model upstream returned ${response.status}`,
        response.status === 429 || response.status >= 500,
      );
    }
    if (response.body === null) {
      throw new ModelDriverError("model upstream returned no body", true);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of block.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const payload = trimmed.slice("data:".length).trim();
            if (payload === "[DONE]") return;
            let parsed: ChatStreamResponse;
            try {
              parsed = JSON.parse(payload) as ChatStreamResponse;
            } catch {
              throw new ModelDriverError("model upstream sent invalid stream data", true);
            }
            const delta = parsed.choices?.[0]?.delta?.content;
            const usage = parsed.usage?.completion_tokens ?? null;
            if (typeof delta === "string" && delta !== "") {
              yield { delta, tokensOut: usage };
            } else if (usage !== null) {
              yield { delta: "", tokensOut: usage };
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async embed(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    texts: string[];
    signal?: AbortSignal;
  }): Promise<number[][]> {
    const data = await this.post<EmbeddingsResponse>(
      input.baseUrl,
      "/embeddings",
      input.apiKey,
      { model: input.model, input: input.texts },
      input.signal,
    );
    const vectors = new Array<number[] | undefined>(input.texts.length);
    for (const item of data.data ?? []) {
      if (item.embedding === undefined || item.embedding.length === 0) {
        throw new ModelDriverError(`missing embedding at index ${item.index}`, true);
      }
      vectors[item.index] = item.embedding;
    }
    if (vectors.some((vector) => vector === undefined)) {
      throw new ModelDriverError("missing embedding in response", true);
    }
    return vectors as number[][];
  }

  async rerank(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    query: string;
    documents: string[];
    topN: number;
    signal?: AbortSignal;
  }): Promise<RankedDocument[]> {
    const data = await this.post<RerankResponse>(
      input.baseUrl,
      "/rerank",
      input.apiKey,
      {
        model: input.model,
        query: input.query,
        documents: input.documents,
        top_n: input.topN,
      },
      input.signal,
    );
    return (data.results ?? []).map((result) => ({
      index: result.index,
      score: result.score ?? result.relevance_score ?? 0,
    }));
  }

  private async post<T>(
    baseUrl: string,
    path: string,
    apiKey: string,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    const url = `${baseUrl.replace(/\/+$/, "")}${path}`;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: combined,
      });
    } catch (error) {
      throw new ModelDriverError(`model request failed: ${messageOf(error)}`, true);
    }

    if (!response.ok) {
      throw new ModelDriverError(
        `model upstream returned ${response.status}`,
        response.status === 429 || response.status >= 500,
      );
    }

    try {
      return (await response.json()) as T;
    } catch {
      throw new ModelDriverError("model upstream returned invalid JSON", true);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toolMessageBody(message: ToolChatMessage): Record<string, unknown> {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId ?? "",
      content: message.content,
      ...(message.toolName === undefined ? {} : { name: message.toolName }),
    };
  }
  if (message.role === "assistant" && message.toolCalls !== undefined && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.content === "" ? null : message.content,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === "") {
    return {};
  }
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ModelDriverError("model returned invalid tool arguments", true);
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ModelDriverError("model returned invalid tool arguments", true);
  }
  return parsed as Record<string, unknown>;
}
