import { timingSafeEqual } from "node:crypto";
import {
  internalRetrievalQuerySchema,
  retrievalQuerySchema,
  type InternalRetrievalItemResponse,
  type InternalRetrievalQueryResponse,
  type RetrievalItemResponse,
  type RetrievalQueryResponse,
} from "@corekg/contracts";
import { AppError, getRequestContext, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { RetrievalService } from "../application/retrieval-service.js";
import type { RetrievalEvidenceRef, RetrievalItem, RetrievalOutput } from "../domain/retrieval.js";

export interface RetrievalPrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
}

export interface RetrievalAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): RetrievalPrincipal;
}

/** Structural copy of tenancy's namespace directory; resolved at the boundary. */
export interface NamespaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export type SpaceDirectoryLike = NamespaceDirectoryLike;

export interface RetrievalRouteDeps {
  service: RetrievalService;
  authenticator: RetrievalAuthenticator;
  spaces: NamespaceDirectoryLike;
  /** Internal routes stay off when empty. */
  token?: string | undefined;
}

export function registerRetrievalRoutes(app: AppServer, deps: RetrievalRouteDeps): void {
  if (deps.token !== undefined && deps.token !== "") {
    const token = deps.token;
    const internal = async (request: FastifyRequest): Promise<void> => {
      const header = request.headers["x-internal-token"];
      const value = typeof header === "string" ? header : "";
      if (!sameToken(value, token)) {
        throw new AppError("unauthenticated", 401, "unauthenticated");
      }
    };
    app.post("/internal/v3/retrieval/query", { preHandler: internal }, async (request) => {
      const parsed = internalRetrievalQuerySchema.safeParse(request.body);
      if (!parsed.success) {
        throw invalid();
      }
      const body = parsed.data;
      const result = await deps.service.query({
        orgId: body.org_id,
        namespaceId: body.namespace_id,
        query: body.query,
        aclSubject: { type: body.subject_type, id: body.subject_id },
        ...(body.mode === undefined ? {} : { mode: body.mode }),
        ...(body.top_k === undefined ? {} : { topK: body.top_k }),
        ...(body.include_evidence === undefined
          ? {}
          : { includeEvidence: body.include_evidence }),
        ...(body.knowledge_types === undefined
          ? {}
          : { knowledgeTypes: body.knowledge_types }),
      });
      return internalResponse(result);
    });
  }

  const { authenticate, principalOf } = deps.authenticator;
  app.post("/v3/retrieval/query", { preHandler: authenticate }, async (request) => {
    const parsed = retrievalQuerySchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const subjectId =
      principal.kind === "api_key" ? principal.apiKeyId : principal.userId;
    if (subjectId === undefined) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
    const body = parsed.data;
    const [namespaceId] = await deps.spaces.resolve(
      principal.orgId,
      [body.namespace_id],
    );
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    const result = await deps.service.query({
      orgId: principal.orgId,
      namespaceId,
      query: body.query,
      aclSubject: { type: principal.kind, id: subjectId },
      ...(body.mode === undefined ? {} : { mode: body.mode }),
      ...(body.top_k === undefined ? {} : { topK: body.top_k }),
      ...(body.include_evidence === undefined
        ? {}
        : { includeEvidence: body.include_evidence }),
      ...(body.knowledge_types === undefined
        ? {}
        : { knowledgeTypes: body.knowledge_types }),
    });
    const namespacePublicIds = await deps.spaces.publicIds(
      principal.orgId,
      [...new Set(result.items.map((item) => item.namespaceId))],
    );
    return publicResponse(
      result,
      getRequestContext()?.traceId ?? "",
      namespacePublicIds,
    );
  });
}

function publicItem(
  item: RetrievalItem,
  namespacePublicIds: Map<number, string>,
): RetrievalItemResponse {
  const namespaceId = namespacePublicIds.get(item.namespaceId) ?? "";
  if (item.kind === "qa") {
    return {
      kind: "qa",
      qa_public_id: item.qaPublicId,
      namespace_id: namespaceId,
      question: item.question,
      content: item.content,
      ...(item.sourceDocumentPublicId === undefined
        ? {}
        : { source_document_public_id: item.sourceDocumentPublicId }),
      ...(item.sourceSheetPublicId === undefined
        ? {}
        : { source_sheet_public_id: item.sourceSheetPublicId }),
      ...(item.sourceRow === undefined ? {} : { source_row: item.sourceRow }),
      scores: item.scores,
    };
  }
  if (item.kind !== "passage") {
    return {
      kind: item.kind,
      public_id: item.publicId,
      namespace_id: namespaceId,
      title: item.title,
      content: item.content,
      scores: item.scores,
      evidence: evidence(item.evidence),
    };
  }
  return {
    kind: "passage",
    passage_public_id: item.passagePublicId,
    document_public_id: item.documentPublicId,
    document_version_public_id: item.documentVersionPublicId,
    namespace_id: namespaceId,
    content: item.content,
    content_type: item.contentType,
    heading_path: item.headingPath,
    page_start: item.pageStart,
    page_end: item.pageEnd,
    scores: item.scores,
    evidence: evidence(item.evidence),
    ...(item.contentBlocks === undefined ? {} : { content_blocks: item.contentBlocks }),
  };
}

function internalItem(item: RetrievalItem): InternalRetrievalItemResponse {
  if (item.kind === "qa") {
    return {
      kind: "qa",
      qa_public_id: item.qaPublicId,
      namespace_id: item.namespaceId,
      question: item.question,
      content: item.content,
      ...(item.sourceDocumentPublicId === undefined
        ? {}
        : { source_document_public_id: item.sourceDocumentPublicId }),
      ...(item.sourceSheetPublicId === undefined
        ? {}
        : { source_sheet_public_id: item.sourceSheetPublicId }),
      ...(item.sourceRow === undefined ? {} : { source_row: item.sourceRow }),
      scores: item.scores,
    };
  }
  if (item.kind !== "passage") {
    return {
      kind: item.kind,
      public_id: item.publicId,
      namespace_id: item.namespaceId,
      title: item.title,
      content: item.content,
      scores: item.scores,
      evidence: evidence(item.evidence),
    };
  }
  return {
    kind: "passage",
    passage_id: item.passageId,
    passage_public_id: item.passagePublicId,
    document_id: item.documentId,
    document_public_id: item.documentPublicId,
    document_version_id: item.documentVersionId,
    document_version_public_id: item.documentVersionPublicId,
    namespace_id: item.namespaceId,
    content: item.content,
    content_type: item.contentType,
    heading_path: item.headingPath,
    page_start: item.pageStart,
    page_end: item.pageEnd,
    scores: item.scores,
    evidence: evidence(item.evidence),
    ...(item.contentBlocks === undefined ? {} : { content_blocks: item.contentBlocks }),
  };
}

function evidence(items: RetrievalEvidenceRef[]) {
  return items.map((item) => ({
    public_id: item.publicId,
    type: item.type,
    page: item.page,
    block_id: item.blockId,
  }));
}

function publicResponse(
  result: RetrievalOutput,
  traceId: string,
  namespacePublicIds: Map<number, string>,
): RetrievalQueryResponse {
  return {
    mode: result.mode,
    degraded: result.degraded,
    took_ms: result.tookMs,
    trace_id: traceId,
    items: result.items.map((item) => publicItem(item, namespacePublicIds)),
  };
}

function internalResponse(result: RetrievalOutput): InternalRetrievalQueryResponse {
  return {
    mode: result.mode,
    degraded: result.degraded,
    took_ms: result.tookMs,
    items: result.items.map(internalItem),
  };
}

function invalid(): AppError {
  return new AppError("invalid_argument", 400, "invalid_request");
}

function sameToken(value: string, expected: string): boolean {
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
