import type { EntityListQuery, EntityListResponse } from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";

/** `GET /v3/entities` on insgraph; public ids only. */
export function listEntities(
  client: CoreKgClient,
  query: EntityListQuery,
): Promise<EntityListResponse> {
  return client.request("insgraph", "/entities", {
    method: "GET",
    query: { ...query },
  });
}
