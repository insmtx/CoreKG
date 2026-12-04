import type { ContextResolveRequest, ContextResolveResponse } from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";

/** `POST /v3/context/resolve` on corekg. */
export function resolveContext(
  client: CoreKgClient,
  request: ContextResolveRequest,
): Promise<ContextResolveResponse> {
  return client.request("corekg", "/context/resolve", { method: "POST", body: request });
}
