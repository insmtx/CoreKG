import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { AclAction, ResourceType } from "@corekg/shared";
import type { FastifyRequest } from "fastify";
import type { CurationService } from "../application/curation-service.js";
import type { PublishRecordService } from "../application/publish-record-service.js";
import type {
  GraphDirectory,
  GraphRef,
  PublishRecordRestorer,
  ReviewCandidate,
  ReviewerRolePort,
  ReviewerRoleRequirement,
} from "../application/ports.js";
import type { PublishAction, PublishTarget } from "../domain/curation.js";
import {
  approveResultResponse,
  publishRecordDetailResponse,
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
  publishRecords: PublishRecordService;
  directory: GraphDirectory;
  authenticator: CurationAuthenticator;
  authorizer: CurationAuthorizer;
  roles: ReviewerRolePort;
  restorer: PublishRecordRestorer;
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

  /**
   * Review config for a candidate's namespace. Prefers findByNamespace;
   * shortcut: minimal directories without it fall back to find(String(ns)),
   * upgrade when every adapter implements findByNamespace.
   */
  const graphForNamespace = async (orgId: number, namespaceId: number): Promise<GraphRef | undefined> => {
    if (deps.directory.findByNamespace !== undefined) {
      return deps.directory.findByNamespace(orgId, namespaceId);
    }
    return deps.directory.find(orgId, String(namespaceId));
  };

  /** Reviewer-role check; runs after write authorization and the plugin gate. */
  const requireReviewerRole = async (
    caller: CurationCaller,
    namespaceId: number,
    graph: GraphRef | undefined,
  ): Promise<void> => {
    const required: ReviewerRoleRequirement = graph?.requireReviewerRole ?? "manager";
    if (caller.kind === "api_key" && caller.apiKeyId === undefined) {
      throw new AppError("reviewer_role_required", 403, "reviewer_role_required");
    }
    const bound = await deps.roles.roleNames({
      orgId: caller.orgId,
      namespaceId,
      subjectType: caller.kind,
      subjectId: caller.kind === "api_key" ? caller.apiKeyId! : caller.userId,
    });
    const satisfied =
      required === "owner"
        ? bound.includes("owner")
        : bound.includes("manager") || bound.includes("owner");
    if (!satisfied) {
      throw new AppError("reviewer_role_required", 403, "reviewer_role_required");
    }
  };

  /** Self-review separation: user callers cannot approve their own candidates. */
  const requireNotSelfReview = (
    caller: CurationCaller,
    graph: GraphRef | undefined,
    candidate: ReviewCandidate,
  ): void => {
    if (
      (graph?.preventSelfReview ?? false) &&
      caller.kind === "user" &&
      candidate.createdBy !== null &&
      candidate.createdBy === caller.userId
    ) {
      throw new AppError("self_review_forbidden", 403, "self_review_forbidden");
    }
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
    const graph = await graphForNamespace(caller.orgId, candidate.namespaceId);
    await requireReviewerRole(caller, candidate.namespaceId, graph);
    requireNotSelfReview(caller, graph, candidate);
    const body = readDecisionBody(request.body);
    const result = await deps.service.approve(
      caller.orgId, candidate, caller.userId, body.reason, caller.kind,
    );
    return approveResultResponse(result);
  });

  app.post("/v3/reviews/:id/reject", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const candidate = await loadCandidate(request, "write");
    const graph = await graphForNamespace(caller.orgId, candidate.namespaceId);
    await requireReviewerRole(caller, candidate.namespaceId, graph);
    const body = readDecisionBody(request.body);
    const result = await deps.service.reject(caller.orgId, candidate, caller.userId, body.reason);
    return approveResultResponse(result);
  });

  app.post("/v3/graphs/:id/publish", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraphNamespace(request, "write");
    const caller = principalOf(request);
    await requireReviewerRole(caller, graphNamespaceId(graph), graph);
    const body = readPublishBody(request.body);
    // Fail closed: precheck every candidate before any publication write.
    for (const publicId of body.candidateIds) {
      const candidate = await deps.service.getCandidate(caller.orgId, publicId);
      if (candidate.namespaceId !== graphNamespaceId(graph)) {
        throw new AppError("not_found", 404, "candidate not found");
      }
      requireNotSelfReview(caller, graph, candidate);
    }
    const results = await deps.service.batchPublish(
      caller.orgId,
      pathParam(request.params, "id"),
      body.candidateIds,
      caller.userId,
      body.reason,
      caller.kind,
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
      {
        targetType: body.targetType,
        ...(body.targetPublicId === undefined ? {} : { targetPublicId: body.targetPublicId }),
        ...(body.targetId === undefined ? {} : { targetId: body.targetId }),
        reason: body.reason,
      },
      caller.userId,
      caller.kind,
    );
    return reply.status(204).send();
  });

  app.get("/v3/graphs/:id/publish-records", { preHandler: authenticate }, async (request) => {
    await loadGraphNamespace(request, "read");
    const caller = principalOf(request);
    const page = await deps.publishRecords.list(
      caller.orgId,
      pathParam(request.params, "id"),
      readPublishRecordFilters(request.query),
    );
    return { items: page.items.map(publishRecordResponse), next_cursor: page.nextCursor };
  });

  app.get("/v3/publish-records/:id", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const record = await deps.publishRecords.detail(caller.orgId, pathParam(request.params, "id"));
    await requireNamespace(deps, caller, record.namespaceId, "read");
    return publishRecordDetailResponse(record);
  });

  app.post("/v3/publish-records/:id/restore", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const record = await deps.publishRecords.detail(caller.orgId, pathParam(request.params, "id"));
    const body = readRestoreBody(request.body);
    await requireNamespace(deps, caller, record.namespaceId, "write");
    await gate.requireEnabled(record.namespaceId, "semantic.graph");
    const outcome = await deps.restorer.restore({
      orgId: caller.orgId,
      recordPublicId: record.publicId,
      actorId: caller.userId,
      actorType: caller.kind,
      reason: body.reason,
    });
    switch (outcome.status) {
      case "not_found":
        throw new AppError("not_found", 404, "publish record not found");
      case "snapshot_unavailable":
        throw new AppError("snapshot_unavailable", 409, "snapshot_unavailable");
      case "invalid":
        throw new AppError("restore_validation_failed", 422, "restore_validation_failed", {
          errors: outcome.errors,
        });
      case "conflict":
        throw new AppError("restore_conflict", 409, outcome.reason);
      case "restored":
        return {
          publish_record: publishRecordResponse(outcome.record),
          target_type: outcome.targetType,
          target_public_id: outcome.targetPublicId,
          version: outcome.version,
        };
    }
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

const PUBLISH_RECORD_ACTIONS: PublishAction[] = ["publish", "update", "deprecate", "delete", "restore"];

function readPublishRecordFilters(query: unknown): {
  targetType: PublishTarget | undefined;
  targetPublicId: string | undefined;
  action: PublishAction | undefined;
  cursor: number | undefined;
  limit: number;
} {
  const record = (query ?? {}) as Record<string, unknown>;
  let targetType: PublishTarget | undefined;
  if (record.target_type !== undefined && record.target_type !== "") {
    if (!REVIEW_TARGET_TYPES.includes(record.target_type as string)) {
      throw new AppError("invalid_argument", 400, "target_type must be entity|relation|fact|event");
    }
    targetType = record.target_type as PublishTarget;
  }
  let targetPublicId: string | undefined;
  if (record.target_public_id !== undefined && record.target_public_id !== "") {
    if (typeof record.target_public_id !== "string") {
      throw new AppError("invalid_argument", 400, "target_public_id must be a string");
    }
    targetPublicId = record.target_public_id;
  }
  let action: PublishAction | undefined;
  if (record.action !== undefined && record.action !== "") {
    if (!PUBLISH_RECORD_ACTIONS.includes(record.action as PublishAction)) {
      throw new AppError("invalid_argument", 400, `action must be one of ${PUBLISH_RECORD_ACTIONS.join("|")}`);
    }
    action = record.action as PublishAction;
  }
  let cursor: number | undefined;
  if (record.cursor !== undefined && record.cursor !== null && record.cursor !== "") {
    if (typeof record.cursor !== "string" || !/^\d+$/.test(record.cursor) || !Number.isSafeInteger(Number(record.cursor))) {
      throw new AppError("invalid_argument", 400, "cursor must be a numeric id");
    }
    cursor = Number(record.cursor);
  }
  let limit = 50;
  if (record.limit !== undefined && record.limit !== null && record.limit !== "") {
    const parsed = Number(record.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      throw new AppError("invalid_argument", 400, "limit must be 1..200");
    }
    limit = parsed;
  }
  return { targetType, targetPublicId, action, cursor, limit };
}

function readRestoreBody(value: unknown): { reason: string } {
  const body = readDecisionBody(value);
  if (body.reason.length > 2000) {
    throw new AppError("invalid_argument", 400, "reason must be at most 2000 characters");
  }
  return body;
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
  targetPublicId?: string;
  targetId?: number;
  reason: string;
} {
  if (value === null || typeof value !== "object") {
    throw new AppError("invalid_argument", 400, "invalid request body");
  }
  const record = value as Record<string, unknown>;
  const targetType = record.target_type;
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
  const rawPublicId = record.target_public_id;
  const rawTargetId = record.target_id;
  const hasPublicId = rawPublicId !== undefined && rawPublicId !== null && rawPublicId !== "";
  const hasTargetId = rawTargetId !== undefined && rawTargetId !== null;
  if (hasPublicId === hasTargetId) {
    throw new AppError(
      "invalid_argument",
      400,
      "exactly one of target_public_id or target_id is required",
    );
  }
  if (hasPublicId) {
    if (typeof rawPublicId !== "string") {
      throw new AppError("invalid_argument", 400, "target_public_id must be a string");
    }
    return { targetType, targetPublicId: rawPublicId, reason: readDecisionBody(value).reason };
  }
  if (typeof rawTargetId !== "number" || !Number.isSafeInteger(rawTargetId) || rawTargetId <= 0) {
    throw new AppError("invalid_argument", 400, "target_id must be a positive integer");
  }
  return { targetType, targetId: rawTargetId, reason: readDecisionBody(value).reason };
}
