import type { EvidenceResponse } from "@corekg/contracts";
import type { CoreKgClient } from "./client.js";

export function getEvidence(client: CoreKgClient, publicId: string): Promise<EvidenceResponse> {
  return client.request("corekg", `/evidences/${encodeURIComponent(publicId)}`, {
    method: "GET",
  });
}
