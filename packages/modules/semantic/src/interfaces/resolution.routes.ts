import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import {
  entityMergeBodySchema,
  resolutionCandidateStatusSchema,
  resolutionGenerateRequestSchema,
  resolutionMergeBodySchema,
} from "@corekg/contracts";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { GraphService } from "../application/graph-service.js";
import type { ResolutionGenerationService } from "../application/resolution-generation.js";
import type { ResolutionService } from "../application/resolution-service.js";
import { encodeExplanation } from "../domain/resolution-match.js";
import {
  issueGraphReadContext,
  parseBody,
  pathParam,
  queryLimit,
  queryNamespacePublicId,
  queryString,
  requireNamespace,
  resolveNamespace,
  type Authenticator,
  type Authorizer,
  type NamespaceDirectory,
} from "./http.js";
import { decisionBody, splitBody } from "./schemas.js";
import { operationResultResponse, resolutionEntitySummaryResponse } from "./serializers.js";

export interface ResolutionRouteDeps {
  resolutions: ResolutionService;
  generation: ResolutionGenerationService;
  graphs: GraphService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  namespaceDirectory: NamespaceDirectory;
  gate?: NamespacePluginGate;
}

export function registerResolutionRoutes(app: AppServer, deps: ResolutionRouteDeps): void {
  const gate = deps.gate ?? allowAllPluginGate;
  app.get(
    "/v3/resolutions/candidates",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const namespacePublicId = queryNamespacePublicId(request);
      if (namespacePublicId === undefined) {
        throw new AppError("invalid_argument", 400, "namespace_id is required");
      }
      const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
      const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
      const limit = queryLimit(request);
      const statusRaw = queryString(request, "status");
      const status =
        statusRaw === undefined ? undefined : parseBody(resolutionCandidateStatusSchema, statusRaw);
      const items = await deps.resolutions.candidates(ctx, {
        ...(limit === undefined ? {} : { limit }),
        ...(status === undefined ? {} : { status }),
      });
      return {
        items: items.map((candidate) => ({
          public_id: candidate.publicId,
          entity_a: candidate.entityA,
          entity_b: candidate.entityB,
          entity_a_summary: resolutionEntitySummaryResponse(candidate.entityASummary),
          entity_b_summary: resolutionEntitySummaryResponse(candidate.entityBSummary),
          score: candidate.score,
          method: candidate.method,
          status: candidate.status,
          explanation:
            candidate.explanation === null ? null : encodeExplanation(candidate.explanation),
          match_input_hash: candidate.matchInputHash,
          matcher_version: candidate.matcherVersion,
          prompt_version: candidate.promptVersion,
          decided_at: candidate.decidedAt,
          decided_by: candidate.decidedBy,
          reason: candidate.reason,
        })),
        nextCursor: null,
      };
    },
  );

  app.post(
    "/v3/graphs/:id/resolutions/generate",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const id = pathParam(request, "id");
      const graph = await deps.graphs.get(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, graph.namespaceId, "write");
      await gate.requireEnabled(graph.namespaceId, "semantic.graph");
      const body = parseBody(resolutionGenerateRequestSchema, request.body ?? {});
      return deps.generation.generate({
        orgId: caller.orgId,
        namespaceId: graph.namespaceId,
        force: body.force ?? false,
      });
    },
  );

  app.post(
    "/v3/resolutions/:id/merge",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(resolutionMergeBodySchema, request.body);
      const id = pathParam(request, "id");
      const namespaceId = await deps.resolutions.candidateNamespace(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, namespaceId, "write");
      await gate.requireEnabled(namespaceId, "semantic.graph");
      const result = await deps.resolutions.merge({
        orgId: caller.orgId,
        candidatePublicId: id,
        actorId: caller.userId,
        reason: body.reason,
        ...(body.idempotency_key === undefined ? {} : { idempotencyKey: body.idempotency_key }),
      });
      return operationResultResponse(result);
    },
  );

  app.post(
    "/v3/resolutions/:id/reject",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(decisionBody, request.body);
      const { id } = request.params as { id: string };
      const namespaceId = await deps.resolutions.candidateNamespace(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, namespaceId, "write");
      await gate.requireEnabled(namespaceId, "semantic.graph");
      await deps.resolutions.reject({
        orgId: caller.orgId,
        candidatePublicId: id,
        actorId: caller.userId,
        reason: body.reason,
      });
      return { ok: true };
    },
  );

  app.post(
    "/v3/entities/:id/split",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(splitBody, request.body);
      const { id } = request.params as { id: string };
      const namespaceId = await deps.resolutions.entityNamespace(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, namespaceId, "write");
      await gate.requireEnabled(namespaceId, "semantic.graph");
      const splits = body.splits?.map((selection) => ({
        name: selection.name,
        ...(selection.merged_entity_public_id === undefined
          ? {}
          : { mergedEntityPublicId: selection.merged_entity_public_id }),
        ...(selection.relations === undefined ? {} : { relations: selection.relations }),
        ...(selection.facts === undefined ? {} : { facts: selection.facts }),
        ...(selection.events === undefined ? {} : { events: selection.events }),
        ...(selection.aliases === undefined ? {} : { aliases: selection.aliases }),
      }));
      const result = await deps.resolutions.split({
        orgId: caller.orgId,
        sourcePublicId: id,
        ...(splits === undefined ? { names: body.names ?? [] } : { splits }),
        actorId: caller.userId,
        reason: body.reason,
        ...(body.idempotency_key === undefined ? {} : { idempotencyKey: body.idempotency_key }),
      });
      return operationResultResponse(result);
    },
  );

  app.post(
    "/v3/entities/:id/merge",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(entityMergeBodySchema, request.body);
      const id = pathParam(request, "id");
      const namespaceId = await deps.resolutions.entityNamespace(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, namespaceId, "write");
      await gate.requireEnabled(namespaceId, "semantic.graph");
      const result = await deps.resolutions.mergeEntities({
        orgId: caller.orgId,
        sourcePublicId: id,
        intoPublicId: body.into,
        actorId: caller.userId,
        reason: body.reason,
        ...(body.idempotency_key === undefined ? {} : { idempotencyKey: body.idempotency_key }),
      });
      return operationResultResponse(result);
    },
  );
}
