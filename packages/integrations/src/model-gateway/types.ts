export type ModelSettings = Record<string, unknown>;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  content: string;
  tokensIn: number;
  tokensOut: number;
}

export interface ChatStreamChunk {
  delta: string;
  tokensOut: number | null;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolChatResult {
  content: string;
  toolCalls: ToolCall[];
  tokensIn: number;
  tokensOut: number;
}

export interface RankedDocument {
  index: number;
  score: number;
}

/** Structurally identical to the port declared by `@corekg/model-gateway`. */
export interface ModelDriver {
  chat(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    enableThinking?: boolean;
    signal?: AbortSignal;
  }): Promise<ChatResult>;

  chatStream(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    enableThinking?: boolean;
    signal?: AbortSignal;
  }): AsyncGenerator<ChatStreamChunk>;

  chatTools?(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
    temperature?: number;
    maxTokens?: number;
    settings?: ModelSettings;
    signal?: AbortSignal;
  }): Promise<ToolChatResult>;

  embed(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    texts: string[];
    signal?: AbortSignal;
  }): Promise<number[][]>;

  rerank(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    query: string;
    documents: string[];
    topN: number;
    signal?: AbortSignal;
  }): Promise<RankedDocument[]>;
}
