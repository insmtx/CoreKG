import type { GraphQueryRequest, GraphQueryResponse } from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";

/** `POST /v3/graphs/:id/query` on insgraph; never routed to corekg. */
export function queryGraph(
  client: CoreKgClient,
  graphPublicId: string,
  request: GraphQueryRequest,
): Promise<GraphQueryResponse> {
  return client.request("insgraph", `/graphs/${encodeURIComponent(graphPublicId)}/query`, {
    method: "POST",
    body: request,
  });
}
