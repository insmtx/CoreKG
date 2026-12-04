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
    signal?: AbortSignal;
  }): Promise<ChatResult>;

  chatStream(input: {
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
  }): AsyncGenerator<ChatStreamChunk>;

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
