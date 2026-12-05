import type { RetrievalQueryRequest, RetrievalQueryResponse } from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";

/** `POST /v3/retrieval/query` on corekg. */
export function retrieve(
  client: CoreKgClient,
  request: RetrievalQueryRequest,
): Promise<RetrievalQueryResponse> {
  return client.request("corekg", "/retrieval/query", { method: "POST", body: request });
}
