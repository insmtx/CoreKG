import type { FactListQuery, FactListResponse } from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";

/** `GET /v3/facts` on insgraph; facts are graph objects, not corekg rows. */
export function listFacts(
  client: CoreKgClient,
  query: FactListQuery,
): Promise<FactListResponse> {
  return client.request("insgraph", "/facts", {
    method: "GET",
    query: { ...query },
  });
}
