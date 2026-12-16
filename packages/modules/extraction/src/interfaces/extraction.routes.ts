import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { AclAction, ResourceType } from "@corekg/shared";
import type { FastifyRequest } from "fastify";
import type { ExtractionService } from "../application/extraction-service.js";
import type { GraphDirectory } from "../application/ports.js";
import { candidateResponse, runResponse } from "./serializers.js";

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
      createdBy: caller.userId,
    });
    return { items: runs.map(runResponse) };
  });

  app.get("/v3/graphs/:id/extractions", { preHandler: authenticate }, async (request) => {
    await loadGraphNamespace(request, "read");
    const caller = principalOf(request);
    const runs = await deps.service.list(
      caller.orgId,
      pathParam(request.params, "id"),
      readLimit(request.query),
    );
    return { items: runs.map(runResponse) };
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
    const candidates = await deps.service.candidates(caller.orgId, run.publicId);
    return { items: candidates.map(candidateResponse) };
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

function readTriggerBody(value: unknown): { document_ids: string[] | undefined } {
  if (value === undefined || value === null) {
    return { document_ids: undefined };
  }
  if (typeof value !== "object") {
    throw new AppError("invalid_argument", 400, "invalid request body");
  }
  const ids = (value as Record<string, unknown>).document_ids;
  if (ids === undefined || ids === null) {
    return { document_ids: undefined };
  }
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || id === "")) {
    throw new AppError("invalid_argument", 400, "document_ids must be string ids");
  }
  return { document_ids: ids as string[] };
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
    return 20;
  }
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new AppError("invalid_argument", 400, "limit must be 1..100");
  }
  return limit;
}
