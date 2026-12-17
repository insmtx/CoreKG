import {
  toRetrievalQueryRequest,
  type EvaluationRetrievalPort,
  type EvaluationRetrievalRequest,
  type RetrievalQueryResponse,
} from "../application/ports.js";

export interface HttpRetrievalClientOptions {
  baseUrl: string;
  token: string;
  path?: string;
  fetch?: typeof fetch;
}

/** fetch-based adapter for 4.1 `POST /v3/retrieval/query`. */
export class HttpRetrievalClient implements EvaluationRetrievalPort {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpRetrievalClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async query(input: EvaluationRetrievalRequest): Promise<RetrievalQueryResponse> {
    // shortcut: 4.1 retrieval contract has no filters field yet; dataset filters stay in the port request
    const body = toRetrievalQueryRequest(input);
    const path = this.options.path ?? "/v3/retrieval/query";
    const url = `${this.options.baseUrl.replace(/\/+$/, "")}${path}`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.options.token}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      const suffix = text === "" ? "" : `: ${text.slice(0, 200)}`;
      throw new Error(`retrieval query failed with HTTP ${response.status}${suffix}`);
    }
    const payload: unknown = await response.json();
    return parseRetrievalResponse(payload);
  }
}

function parseRetrievalResponse(payload: unknown): RetrievalQueryResponse {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !Array.isArray((payload as { items?: unknown }).items)
  ) {
    throw new Error("invalid retrieval response: missing items[]");
  }
  return payload as RetrievalQueryResponse;
}
