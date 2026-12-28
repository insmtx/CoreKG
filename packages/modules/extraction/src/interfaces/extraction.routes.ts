import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import {
  candidateEditRequestSchema,
  candidateStatusSchema,
  candidateTargetTypeSchema,
  extractionTriggerRequestSchema,
  type CandidateEditRequest,
  type ExtractionTriggerRequest,
} from "@corekg/contracts";
import type { AclAction, ResourceType } from "@corekg/shared";
import type { FastifyRequest } from "fastify";
import type { CandidateService } from "../application/candidate-service.js";
import type { ExtractionService } from "../application/extraction-service.js";
import type { GraphDirectory } from "../application/ports.js";
import type { CandidateStatus, CandidateTarget } from "../domain/extraction.js";
import {
  candidateDetailResponse,
  candidateResponse,
  runResponse,
  sourceCandidateResponse,
} from "./serializers.js";

/** Caller shape satisfied by tenancy's principal. */
export interface ExtractionCaller {
  orgId: number;
  userId: number;
  kind: "user" | "api_key";
  apiKeyId?: number;
}

/** Structural port satisfied by tenancy's authenticator. */
export interface ExtractionAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): ExtractionCaller;
}

/** Structural port satisfied by the permission module's authorizer. */
export interface ExtractionAuthorizer {
  require(input: {
    principal: ExtractionCaller;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    namespaceId: number;
  }): Promise<void>;
}

export interface ExtractionRouteDeps {
  service: ExtractionService;
  candidates: CandidateService;
  directory: GraphDirectory;
  authenticator: ExtractionAuthenticator;
  authorizer: ExtractionAuthorizer;
  gate?: NamespacePluginGate;
}

export function registerExtractionRoutes(app: AppServer, deps: ExtractionRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  const loadGraphNamespace = async (request: FastifyRequest, action: AclAction): Promise<number> => {
    const caller = principalOf(request);
    const graph = await deps.directory.find(caller.orgId, pathParam(request.params, "id"));
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    const namespaceId = graph.namespaceId;
    if (namespaceId === undefined || namespaceId <= 0) {
      throw new AppError("internal_error", 500, "graph namespace missing");
    }
    await requireNamespace(deps, caller, namespaceId, action);
    return namespaceId;
  };

  app.post("/v3/graphs/:id/extractions", { preHandler: authenticate }, async (request) => {
    const namespaceId = await loadGraphNamespace(request, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const caller = principalOf(request);
    const body = readTriggerBody(request.body);
    const runs = await deps.service.trigger(caller.orgId, pathParam(request.params, "id"), {
      documentIds: body.document_ids,
      documentVersionIds: body.document_version_ids,
      ...(body.model_profile_id === undefined ? {} : { modelProfileId: body.model_profile_id }),
      ...(body.prompt_version === undefined ? {} : { promptVersion: body.prompt_version }),
      ...(body.max_input_chars === undefined ? {} : { maxInputChars: body.max_input_chars }),
      createdBy: caller.userId,
    });
    return { items: runs.map(runResponse) };
  });

  app.get("/v3/graphs/:id/extractions", { preHandler: authenticate }, async (request) => {
    await loadGraphNamespace(request, "read");
    const caller = principalOf(request);
    const page = await deps.service.list(caller.orgId, pathParam(request.params, "id"), {
      ...readCursor(request.query),
      limit: readLimit(request.query, 20, 100),
    });
    return { items: page.items.map(runResponse), next_cursor: page.nextCursor };
  });

  app.get("/v3/extractions/:id", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const run = await deps.service.get(caller.orgId, pathParam(request.params, "id"));
    await requireNamespace(deps, caller, run.namespaceId, "read");
    return runResponse(run);
  });

  app.get("/v3/extractions/:id/candidates", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const run = await deps.service.get(caller.orgId, pathParam(request.params, "id"));
    await requireNamespace(deps, caller, run.namespaceId, "read");
    const page = await deps.candidates.listForRun(caller.orgId, run.publicId, {
      ...readCandidateFilters(request.query),
      ...readCursor(request.query),
      limit: readLimit(request.query, 100, 200),
    });
    return {
      items: page.items.map((view) => candidateResponse(view, view.evidence)),
      next_cursor: page.nextCursor,
    };
  });

  app.get("/v3/candidates/:id", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const detail = await deps.candidates.detail(caller.orgId, pathParam(request.params, "id"));
    await requireNamespace(deps, caller, detail.candidate.namespaceId, "read");
    return candidateDetailResponse(detail.candidate, detail.publications);
  });

  app.patch("/v3/candidates/:id", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const publicId = pathParam(request.params, "id");
    const body = readEditBody(request.body);
    // Namespace write + capability gate before any mutation (ruling 5).
    const existing = await deps.candidates.detail(caller.orgId, publicId);
    await requireNamespace(deps, caller, existing.candidate.namespaceId, "write");
    await gate.requireEnabled(existing.candidate.namespaceId, "semantic.graph");
    const detail = await deps.candidates.edit({
      orgId: caller.orgId,
      publicId,
      payload: body.payload,
      version: body.version,
      ...(body.reason === undefined ? {} : { reason: body.reason }),
      editedBy: caller.userId,
    });
    return candidateDetailResponse(detail.candidate, detail.publications);
  });

  app.get("/v3/graphs/:id/source-candidates", { preHandler: authenticate }, async (request) => {
    const namespaceId = await loadGraphNamespace(request, "read");
    const caller = principalOf(request);
    const query = request.query as Record<string, unknown> | undefined;
    const targetType = candidateTargetTypeSchema.safeParse(query?.target_type);
    if (!targetType.success) {
      throw new AppError("invalid_argument", 400, "target_type must be entity|relation|fact|event");
    }
    const targetPublicId = query?.target_public_id;
    if (typeof targetPublicId !== "string" || targetPublicId === "") {
      throw new AppError("invalid_argument", 400, "target_public_id is required");
    }
    const items = await deps.candidates.listSourceCandidates({
      orgId: caller.orgId,
      namespaceId,
      targetType: targetType.data,
      targetPublicId,
    });
    return { items: items.map(sourceCandidateResponse) };
  });

  app.post("/v3/extractions/:id/retry", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const run = await deps.service.get(caller.orgId, pathParam(request.params, "id"));
    await requireNamespace(deps, caller, run.namespaceId, "write");
    await gate.requireEnabled(run.namespaceId, "semantic.graph");
    const retried = await deps.service.retry(caller.orgId, run.publicId);
    return runResponse(retried);
  });
}

async function requireNamespace(
  deps: ExtractionRouteDeps,
  caller: ExtractionCaller,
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

function readTriggerBody(value: unknown): ExtractionTriggerRequest {
  const parsed = extractionTriggerRequestSchema.safeParse(value ?? {});
  if (!parsed.success) {
    throw new AppError("invalid_argument", 400, "invalid request body", {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function pathParam(params: unknown, field: string): string {
  const value = (params as Record<string, unknown>)[field];
  if (typeof value !== "string" || value === "") {
    throw new AppError("invalid_argument", 400, `${field} is required`);
  }
  return value;
}

function readEditBody(value: unknown): CandidateEditRequest {
  const parsed = candidateEditRequestSchema.safeParse(value ?? {});
  if (!parsed.success) {
    throw new AppError("invalid_argument", 400, "invalid request body", {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function readLimit(query: unknown, fallback: number, max: number): number {
  const raw = (query as Record<string, unknown> | undefined)?.limit;
  if (raw === undefined || raw === null || raw === "") {
    return fallback;
  }
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new AppError("invalid_argument", 400, `limit must be 1..${max}`);
  }
  return limit;
}

/** Keyset cursor: plain numeric row id string (same convention as graph lists). */
function readCursor(query: unknown): { cursor?: number } {
  const raw = (query as Record<string, unknown> | undefined)?.cursor;
  if (raw === undefined || raw === null || raw === "") {
    return {};
  }
  if (typeof raw !== "string" || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new AppError("invalid_argument", 400, "cursor must be a numeric id");
  }
  return { cursor: Number(raw) };
}

function readCandidateFilters(query: unknown): {
  status?: CandidateStatus;
  targetType?: CandidateTarget;
  hasValidationErrors?: boolean;
} {
  const record = query as Record<string, unknown> | undefined;
  const filters: {
    status?: CandidateStatus;
    targetType?: CandidateTarget;
    hasValidationErrors?: boolean;
  } = {};
  if (record?.status !== undefined && record.status !== "") {
    const status = candidateStatusSchema.safeParse(record.status);
    if (!status.success) {
      throw new AppError("invalid_argument", 400, "invalid status filter");
    }
    filters.status = status.data;
  }
  if (record?.target_type !== undefined && record.target_type !== "") {
    const targetType = candidateTargetTypeSchema.safeParse(record.target_type);
    if (!targetType.success) {
      throw new AppError("invalid_argument", 400, "target_type must be entity|relation|fact|event");
    }
    filters.targetType = targetType.data;
  }
  if (record?.has_validation_errors !== undefined && record.has_validation_errors !== "") {
    if (record.has_validation_errors !== "true" && record.has_validation_errors !== "false") {
      throw new AppError("invalid_argument", 400, "has_validation_errors must be true|false");
    }
    filters.hasValidationErrors = record.has_validation_errors === "true";
  }
  return filters;
}
