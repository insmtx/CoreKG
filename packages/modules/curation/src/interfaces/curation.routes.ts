import { AppError, type AppServer } from "@corekg/framework";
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
    spaceId: number;
  }): Promise<void>;
}

export interface CurationRouteDeps {
  service: CurationService;
  directory: GraphDirectory;
  authenticator: CurationAuthenticator;
  authorizer: CurationAuthorizer;
}

export function registerCurationRoutes(app: AppServer, deps: CurationRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const loadGraphSpace = async (request: FastifyRequest, action: AclAction) => {
    const caller = principalOf(request);
    const graph = await deps.directory.find(caller.orgId, pathParam(request.params, "id"));
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    await requireSpace(deps, caller, graph.spaceId, action);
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
    await requireSpace(deps, caller, candidate.spaceId, action);
    return candidate;
  };

  app.get("/v3/graphs/:id/reviews", { preHandler: authenticate }, async (request) => {
    await loadGraphSpace(request, "read");
    const caller = principalOf(request);
    const candidates = await deps.service.listReviews(
      caller.orgId,
      pathParam(request.params, "id"),
      readLimit(request.query),
    );
    return { items: candidates.map(reviewCandidateResponse) };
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
    await loadGraphSpace(request, "write");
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
    await loadGraphSpace(request, "write");
    const caller = principalOf(request);
    const body = readDeprecateBody(request.body);
    await deps.service.deprecate(
      caller.orgId,
      pathParam(request.params, "id"),
      { targetType: body.targetType, targetId: body.targetId, reason: body.reason },
      caller.userId,
    );
    return reply.status(204).send();
  });

  app.get("/v3/graphs/:id/publish-records", { preHandler: authenticate }, async (request) => {
    await loadGraphSpace(request, "read");
    const caller = principalOf(request);
    const records = await deps.service.history(
      caller.orgId,
      pathParam(request.params, "id"),
      readLimit(request.query),
    );
    return { items: records.map(publishRecordResponse) };
  });
}

async function requireSpace(
  deps: CurationRouteDeps,
  caller: CurationCaller,
  spaceId: number,
  action: AclAction,
): Promise<void> {
  await deps.authorizer.require({
    principal: caller,
    action,
    resourceType: "space",
    resourceId: spaceId,
    spaceId,
  });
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
  targetId: number;
  reason: string;
} {
  if (value === null || typeof value !== "object") {
    throw new AppError("invalid_argument", 400, "invalid request body");
  }
  const record = value as Record<string, unknown>;
  const targetType = record.target_type;
  const targetId = Number(record.target_id);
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
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw new AppError("invalid_argument", 400, "target_id must be a positive integer");
  }
  return { targetType, targetId, reason: readDecisionBody(value).reason };
}
