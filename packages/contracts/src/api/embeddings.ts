/** OpenAI-compatible embedding request; `input` accepts one text or many. */
export interface EmbeddingRequest {
  model?: string;
  input: string | string[];
  dimensions?: number;
  encoding_format?: "float" | "base64";
}

export interface EmbeddingDatum {
  object: "embedding";
  /** Original position in the input; failed rows are omitted, leaving a gap. */
  index: number;
  embedding: number[];
}

export interface EmbeddingResponse {
  object: "list";
  data: EmbeddingDatum[];
  model: string;
  usage: { prompt_tokens: number; total_tokens: number };
}

export interface RerankRequest {
  model?: string;
  query: string;
  documents: string[];
  top_n?: number;
}

export interface RerankResult {
  index: number;
  relevance_score: number;
}

export interface RerankResponse {
  results: RerankResult[];
}
