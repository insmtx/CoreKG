import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { ResolutionService } from "../application/resolution-service.js";
import {
  parseBody,
  queryLimit,
  queryNamespacePublicId,
  requireNamespace,
  resolveNamespace,
  type Authenticator,
  type Authorizer,
  type NamespaceDirectory,
} from "./http.js";
import { decisionBody, splitBody } from "./schemas.js";

export interface ResolutionRouteDeps {
  resolutions: ResolutionService;
  authenticator: Authenticator;
  authorizer: Authorizer;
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
      await requireNamespace(deps.authorizer, caller, namespaceId, "read");
      const limit = queryLimit(request);
      const items = await deps.resolutions.candidates({
        orgId: caller.orgId,
        namespaceId,
        ...(limit === undefined ? {} : { limit }),
      });
      return {
        items: items.map((candidate) => ({
          public_id: candidate.publicId,
          entity_a: candidate.entityA,
          entity_b: candidate.entityB,
          score: candidate.score,
          method: candidate.method,
          status: candidate.status,
        })),
        nextCursor: null,
      };
    },
  );

  app.post(
    "/v3/resolutions/:id/merge",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(decisionBody, request.body);
      const { id } = request.params as { id: string };
      const namespaceId = await deps.resolutions.candidateNamespace(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, namespaceId, "write");
      await gate.requireEnabled(namespaceId, "semantic.graph");
      await deps.resolutions.merge({
        orgId: caller.orgId,
        candidatePublicId: id,
        actorId: caller.userId,
        reason: body.reason,
      });
      return { ok: true };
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
      await deps.resolutions.split({
        orgId: caller.orgId,
        sourcePublicId: id,
        ...(splits === undefined ? { names: body.names ?? [] } : { splits }),
        actorId: caller.userId,
        reason: body.reason,
        ...(body.idempotency_key === undefined ? {} : { idempotencyKey: body.idempotency_key }),
      });
      return { ok: true };
    },
  );
}
