import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { AclAction, ResourceType } from "@corekg/shared";
import type { FastifyRequest } from "fastify";
import type { CurationService } from "../application/curation-service.js";
import type { GraphDirectory, ReviewCandidate } from "../application/ports.js";
import {
  approveResultResponse,
  publishRecordResponse,
  reviewCandidateResponse,
} from "./serializers.js";

export interface CurationCaller {
  orgId: number;
  userId: number;
  kind: "user" | "api_key";
  apiKeyId?: number;
}

export interface CurationAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): CurationCaller;
}

export interface CurationAuthorizer {
  require(input: {
    principal: CurationCaller;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    namespaceId: number;
  }): Promise<void>;
}

export interface CurationRouteDeps {
  service: CurationService;
  directory: GraphDirectory;
  authenticator: CurationAuthenticator;
  authorizer: CurationAuthorizer;
  /** Capability gate for curation writes; reads stay open. */
  gate?: NamespacePluginGate;
}

export function registerCurationRoutes(app: AppServer, deps: CurationRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  const loadGraphNamespace = async (request: FastifyRequest, action: AclAction) => {
    const caller = principalOf(request);
    const graph = await deps.directory.find(caller.orgId, pathParam(request.params, "id"));
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    await requireNamespace(deps, caller, graphNamespaceId(graph), action);
    if (action !== "read") {
      await gate.requireEnabled(graphNamespaceId(graph), "semantic.graph");
    }
    return graph;
  };

  const loadCandidate = async (
    request: FastifyRequest,
    action: AclAction,
  ): Promise<ReviewCandidate> => {
    const caller = principalOf(request);
    const candidate = await deps.service.getCandidate(
      caller.orgId,
      pathParam(request.params, "id"),
    );
    await requireNamespace(deps, caller, candidate.namespaceId, action);
    if (action !== "read") {
      await gate.requireEnabled(candidate.namespaceId, "semantic.graph");
    }
    return candidate;
  };

  app.get("/v3/graphs/:id/reviews", { preHandler: authenticate }, async (request) => {
    await loadGraphNamespace(request, "read");
    const caller = principalOf(request);
    const page = await deps.service.listReviews(
      caller.orgId,
      pathParam(request.params, "id"),
      readReviewFilters(request.query),
    );
    return { items: page.items.map(reviewCandidateResponse), next_cursor: page.nextCursor };
  });

  app.post("/v3/reviews/:id/approve", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const candidate = await loadCandidate(request, "write");
    const body = readDecisionBody(request.body);
    const result = await deps.service.approve(caller.orgId, candidate, caller.userId, body.reason);
    return approveResultResponse(result);
  });

  app.post("/v3/reviews/:id/reject", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const candidate = await loadCandidate(request, "write");
    const body = readDecisionBody(request.body);
    const result = await deps.service.reject(caller.orgId, candidate, caller.userId, body.reason);
    return approveResultResponse(result);
  });

  app.post("/v3/graphs/:id/publish", { preHandler: authenticate }, async (request) => {
    await loadGraphNamespace(request, "write");
    const caller = principalOf(request);
    const body = readPublishBody(request.body);
    const results = await deps.service.batchPublish(
      caller.orgId,
      pathParam(request.params, "id"),
      body.candidateIds,
      caller.userId,
      body.reason,
    );
    return { items: results.map(approveResultResponse) };
  });

  app.post("/v3/graphs/:id/deprecate", { preHandler: authenticate }, async (request, reply) => {
    await loadGraphNamespace(request, "write");
    const caller = principalOf(request);
    const body = readDeprecateBody(request.body);
    await deps.service.deprecate(
      caller.orgId,
      pathParam(request.params, "id"),
      { targetType: body.targetType, targetPublicId: body.targetPublicId, reason: body.reason },
      caller.userId,
    );
    return reply.status(204).send();
  });

  app.get("/v3/graphs/:id/publish-records", { preHandler: authenticate }, async (request) => {
    await loadGraphNamespace(request, "read");
    const caller = principalOf(request);
    const records = await deps.service.history(
      caller.orgId,
      pathParam(request.params, "id"),
      readLimit(request.query),
    );
    return { items: records.map(publishRecordResponse) };
  });
}

async function requireNamespace(
  deps: CurationRouteDeps,
  caller: CurationCaller,
  namespaceId: number,
  action: AclAction,
): Promise<void> {
  await deps.authorizer.require({
    principal: caller,
    action,
    resourceType: "space",
    resourceId: namespaceId,
    namespaceId,
  });
}

function graphNamespaceId(graph: { namespaceId?: number }): number {
  const namespaceId = graph.namespaceId;
  if (namespaceId === undefined || namespaceId <= 0) {
    throw new AppError("internal_error", 500, "graph namespace missing");
  }
  return namespaceId;
}

function pathParam(params: unknown, field: string): string {
  const value = (params as Record<string, unknown>)[field];
  if (typeof value !== "string" || value === "") {
    throw new AppError("invalid_argument", 400, `${field} is required`);
  }
  return value;
}

function readLimit(query: unknown): number {
  const raw = (query as Record<string, unknown> | undefined)?.limit;
  if (raw === undefined || raw === null || raw === "") {
    return 50;
  }
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new AppError("invalid_argument", 400, "limit must be 1..200");
  }
  return limit;
}

const REVIEW_STATUSES = ["proposed", "under_review", "conflicted", "published", "rejected"];
const REVIEW_TARGET_TYPES = ["entity", "relation", "fact", "event"];

function readReviewFilters(query: unknown): {
  status: string | undefined;
  targetType: string | undefined;
  hasValidationErrors: boolean | undefined;
  minConfidence: number | undefined;
  maxConfidence: number | undefined;
  cursor: number | undefined;
  limit: number;
} {
  const record = (query ?? {}) as Record<string, unknown>;
  const rawStatus = record.status;
  let status: string | undefined;
  if (rawStatus !== undefined && rawStatus !== "") {
    if (typeof rawStatus !== "string" || !REVIEW_STATUSES.includes(rawStatus)) {
      throw new AppError("invalid_argument", 400, `status must be one of ${REVIEW_STATUSES.join("|")}`);
    }
    status = rawStatus;
  }
  const rawType = record.target_type;
  let targetType: string | undefined;
  if (rawType !== undefined && rawType !== "") {
    if (typeof rawType !== "string" || !REVIEW_TARGET_TYPES.includes(rawType)) {
      throw new AppError("invalid_argument", 400, "target_type must be entity|relation|fact|event");
    }
    targetType = rawType;
  }
  let hasValidationErrors: boolean | undefined;
  if (record.has_validation_errors !== undefined && record.has_validation_errors !== "") {
    if (record.has_validation_errors !== "true" && record.has_validation_errors !== "false") {
      throw new AppError("invalid_argument", 400, "has_validation_errors must be true|false");
    }
    hasValidationErrors = record.has_validation_errors === "true";
  }
  let cursor: number | undefined;
  if (record.cursor !== undefined && record.cursor !== null && record.cursor !== "") {
    if (typeof record.cursor !== "string" || !/^\d+$/.test(record.cursor) || !Number.isSafeInteger(Number(record.cursor))) {
      throw new AppError("invalid_argument", 400, "cursor must be a numeric id");
    }
    cursor = Number(record.cursor);
  }
  const minConfidence = readConfidence(record.min_confidence, "min_confidence");
  const maxConfidence = readConfidence(record.max_confidence, "max_confidence");
  if (minConfidence !== undefined && maxConfidence !== undefined && minConfidence > maxConfidence) {
    throw new AppError("invalid_argument", 400, "min_confidence must not exceed max_confidence");
  }
  const rawLimit = record.limit;
  let limit = 100;
  if (rawLimit !== undefined && rawLimit !== null && rawLimit !== "") {
    const parsed = Number(rawLimit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      throw new AppError("invalid_argument", 400, "limit must be 1..200");
    }
    limit = parsed;
  }
  return { status, targetType, hasValidationErrors, minConfidence, maxConfidence, cursor, limit };
}

function readConfidence(raw: unknown, field: string): number | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new AppError("invalid_argument", 400, `${field} must be 0..1`);
  }
  return value;
}

function readDecisionBody(value: unknown): { reason: string } {
  if (value === undefined || value === null) {
    return { reason: "" };
  }
  if (typeof value !== "object") {
    throw new AppError("invalid_argument", 400, "invalid request body");
  }
  const reason = (value as Record<string, unknown>).reason;
  if (reason === undefined || reason === null) {
    return { reason: "" };
  }
  if (typeof reason !== "string") {
    throw new AppError("invalid_argument", 400, "reason must be a string");
  }
  return { reason };
}

function readPublishBody(value: unknown): { candidateIds: string[]; reason: string } {
  if (value === null || typeof value !== "object") {
    throw new AppError("invalid_argument", 400, "invalid request body");
  }
  const record = value as Record<string, unknown>;
  const ids = record.candidate_ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== "string" || id === "")) {
    throw new AppError("invalid_argument", 400, "candidate_ids must be a non-empty string array");
  }
  return { candidateIds: ids as string[], reason: readDecisionBody(value).reason };
}

function readDeprecateBody(value: unknown): {
  targetType: string;
  targetPublicId: string;
  reason: string;
} {
  if (value === null || typeof value !== "object") {
    throw new AppError("invalid_argument", 400, "invalid request body");
  }
  const record = value as Record<string, unknown>;
  const targetType = record.target_type;
  const targetPublicId = record.target_public_id;
  if (
    targetType !== "entity" &&
    targetType !== "relation" &&
    targetType !== "fact" &&
    targetType !== "event"
  ) {
    throw new AppError(
      "invalid_argument",
      400,
      "target_type must be entity, relation, fact or event",
    );
  }
  if (typeof targetPublicId !== "string" || targetPublicId === "") {
    throw new AppError("invalid_argument", 400, "target_public_id is required");
  }
  return { targetType, targetPublicId, reason: readDecisionBody(value).reason };
}
