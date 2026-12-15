import { timingSafeEqual } from "node:crypto";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { EvidenceService } from "../application/evidence-service.js";
import type { NewEvidence } from "../application/ports.js";
import {
  EVIDENCE_TYPES,
  LINK_TARGETS,
  type Evidence,
  type EvidenceType,
  type LinkTarget,
} from "../domain/evidence.js";

export interface EvidenceRouteDeps {
  service: EvidenceService;
  token: string;
}

export function registerEvidenceRoutes(app: AppServer, deps: EvidenceRouteDeps): void {
  const internal = async (request: FastifyRequest): Promise<void> => {
    const header = request.headers["x-internal-token"];
    const value = typeof header === "string" ? header : "";
    if (!sameToken(value, deps.token)) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
  };

  app.post(
    "/internal/v3/evidences",
    { preHandler: internal },
    async (request, reply) => {
      const body = objectOf(request.body);
      const items = Array.isArray(body.items) ? body.items : [];
      const evidence = await deps.service.createBatch(items.map(newEvidenceOf));
      return reply.status(201).send({ items: evidence.map(evidenceDto) });
    },
  );

  app.get(
    "/internal/v3/evidences/:id",
    { preHandler: internal },
    async (request) => {
      const orgId = requiredInteger(objectOf(request.query), "org_id");
      const { id } = request.params as { id: string };
      return evidenceDto(await deps.service.get(orgId, id));
    },
  );

  app.get("/internal/v3/evidences", { preHandler: internal }, async (request) => {
    const query = objectOf(request.query);
    const orgId = requiredInteger(query, "org_id");
    const targetType = requiredString(query, "target_type");
    if (!LINK_TARGETS.includes(targetType as LinkTarget)) {
      throw invalid("invalid_target_type");
    }
    const targetId = requiredInteger(query, "target_id");
    const items = await deps.service.listByTarget(orgId, targetType, targetId);
    return { items: items.map(evidenceDto) };
  });

  app.post(
    "/internal/v3/evidences/:id/invalidate",
    { preHandler: internal },
    async (request) => {
      const { id } = request.params as { id: string };
      const body = objectOf(request.body);
      const orgId = requiredInteger(body, "org_id");
      const namespaceId = optionalInteger(body, "namespace_id") ?? requiredInteger(body, "space_id");
      // The path id is public; resolve it to the internal id the update needs.
      const evidence = await deps.service.get(orgId, id);
      const count = await deps.service.invalidate(orgId, namespaceId, [evidence.id]);
      return { invalidated: count };
    },
  );
}

function evidenceDto(evidence: Evidence): Record<string, unknown> {
  return {
    id: evidence.publicId,
    internal_id: evidence.id,
    org_id: evidence.orgId,
    namespace_id: evidence.namespaceId,
    space_id: evidence.spaceId,
    document_id: evidence.documentId,
    document_version_id: evidence.documentVersionId,
    passage_id: evidence.passageId,
    block_id: evidence.blockId,
    page: evidence.page,
    bbox: evidence.bbox,
    evidence_type: evidence.evidenceType,
    content: evidence.content,
    content_hash: evidence.contentHash,
    provenance: evidence.provenance,
    confidence: evidence.confidence,
    status: evidence.status,
    created_at: evidence.createdAt.toISOString(),
  };
}

function newEvidenceOf(value: unknown): NewEvidence {
  const body = objectOf(value);
  const evidenceType = requiredString(body, "evidence_type");
  if (!EVIDENCE_TYPES.includes(evidenceType as EvidenceType)) {
    throw invalid("invalid_evidence_type");
  }
  return {
    orgId: requiredInteger(body, "org_id"),
    namespaceId: optionalInteger(body, "namespace_id") ?? requiredInteger(body, "space_id"),
    sourceId: optionalInteger(body, "source_id") ?? null,
    documentId: optionalInteger(body, "document_id") ?? null,
    documentVersionId: optionalInteger(body, "document_version_id") ?? null,
    passageId: optionalInteger(body, "passage_id") ?? null,
    blockId: optionalString(body, "block_id") ?? "",
    page: optionalInteger(body, "page") ?? null,
    ...(body.bbox === undefined ? {} : { bbox: body.bbox }),
    evidenceType: evidenceType as EvidenceType,
    content: requiredString(body, "content"),
    ...(body.provenance === undefined ? {} : { provenance: body.provenance }),
    confidence: optionalNumber(body, "confidence") ?? null,
    links: Array.isArray(body.links) ? body.links.map(linkOf) : [],
  };
}

function linkOf(value: unknown): { targetType: LinkTarget; targetId: number; relation: string } {
  const body = objectOf(value);
  const targetType = requiredString(body, "target_type");
  if (!LINK_TARGETS.includes(targetType as LinkTarget)) {
    throw invalid("invalid_target_type");
  }
  return {
    targetType: targetType as LinkTarget,
    targetId: requiredInteger(body, "target_id"),
    relation: optionalString(body, "relation") ?? "supports",
  };
}

function sameToken(value: string, expected: string): boolean {
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = optionalString(body, key);
  if (value === undefined || value === "") {
    throw invalid(`${key}_required`);
  }
  return value;
}

function optionalInteger(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function requiredInteger(body: Record<string, unknown>, key: string): number {
  const value = optionalInteger(body, key);
  if (value === undefined) {
    throw invalid(`${key}_required`);
  }
  return value;
}

function optionalNumber(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
