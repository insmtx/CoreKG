import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { EvidenceService } from "../application/evidence-service.js";
import type { Evidence } from "../domain/evidence.js";

export interface EvidenceCaller {
  orgId: number;
  userId: number;
  apiKeyId?: number | undefined;
}

export interface EvidenceAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): EvidenceCaller;
}

export interface PublicEvidenceRouteDeps {
  service: EvidenceService;
  authenticator: EvidenceAuthenticator;
  /** A caller without read access gets the same 404 as a missing evidence. */
  canReadSpace(caller: EvidenceCaller, namespaceId: number): Promise<boolean>;
}

const NOT_FOUND = (): AppError => new AppError("evidence_not_found", 404, "evidence_not_found");

export function registerPublicEvidenceRoutes(
  app: AppServer,
  deps: PublicEvidenceRouteDeps,
): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.get("/v3/evidences/:public_id", async (request) => {
    await authenticate(request);
    const caller = principalOf(request);
    const { public_id: publicId } = request.params as { public_id: string };
    const evidence = await deps.service.get(caller.orgId, publicId);
    if (!(await deps.canReadSpace(caller, evidence.namespaceId))) {
      throw NOT_FOUND();
    }
    return evidenceDto(evidence);
  });
}

function evidenceDto(evidence: Evidence): Record<string, unknown> {
  return {
    public_id: evidence.publicId,
    type: evidence.evidenceType,
    page: evidence.page,
    block_id: evidence.blockId,
    content: evidence.content,
    created_at: evidence.createdAt.toISOString(),
  };
}
