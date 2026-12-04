export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  content: string;
  tokensIn: number;
  tokensOut: number;
}

export interface RankedDocument {
  index: number;
  score: number;
}

/**
 * Upstream model driver. Implemented in `packages/integrations/model-gateway`;
 * modules only see this port and never import the adapter.
 */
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
