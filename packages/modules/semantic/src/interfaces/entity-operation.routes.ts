import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { EntityOperationService } from "../application/entity-operation-service.js";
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
import { revertBody } from "./schemas.js";
import {
  operationDetailResponse,
  operationSummaryResponse,
  stripInternalIds,
} from "./serializers.js";

export interface EntityOperationRouteDeps {
  operations: EntityOperationService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  namespaceDirectory: NamespaceDirectory;
  gate?: NamespacePluginGate;
}

export function registerEntityOperationRoutes(app: AppServer, deps: EntityOperationRouteDeps): void {
  const gate = deps.gate ?? allowAllPluginGate;
  app.post(
    "/v3/entity-operations/:id/revert",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const body = parseBody(revertBody, request.body);
      const id = pathParam(request, "id");
      const namespaceId = await deps.operations.operationNamespace(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, namespaceId, "write");
      await gate.requireEnabled(namespaceId, "semantic.graph");
      let result;
      try {
        result = await deps.operations.revert({
          operationPublicId: id,
          idempotencyKey: body.idempotency_key,
          actorId: caller.userId,
          reason: body.reason,
        });
      } catch (error) {
        // Conflict details carry persisted diffs; strip internal ids at the boundary.
        if (error instanceof AppError && error.details !== undefined) {
          throw new AppError(
            error.code,
            error.status,
            error.message,
            stripInternalIds(error.details) as Record<string, unknown>,
          );
        }
        throw error;
      }
      return {
        operation_status: result.operationStatus,
        restored: result.restored.map((target) => ({
          target_type: target.targetType,
          target_public_id: target.targetPublicId,
        })),
        conflicts: result.conflicts.map((conflict) => ({
          target: {
            target_type: conflict.target.targetType,
            target_public_id: conflict.target.targetPublicId,
          },
          diff: stripInternalIds(conflict.diff),
        })),
      };
    },
  );

  app.get(
    "/v3/entity-operations",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const namespacePublicId = queryNamespacePublicId(request);
      if (namespacePublicId === undefined) {
        throw new AppError("invalid_argument", 400, "namespace_id is required");
      }
      const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
      const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
      const entityPublicId = queryString(request, "entity_id");
      const limit = queryLimit(request);
      const entries = await deps.operations.listOperations(ctx, {
        ...(entityPublicId === undefined ? {} : { entityPublicId }),
        ...(limit === undefined ? {} : { limit }),
      });
      return { items: entries.map(operationSummaryResponse) };
    },
  );

  app.get(
    "/v3/entity-operations/:id",
    { preHandler: deps.authenticator.authenticate },
    async (request) => {
      const caller = deps.authenticator.principalOf(request);
      const id = pathParam(request, "id");
      const namespaceId = await deps.operations.operationNamespace(caller.orgId, id);
      const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
      const { entry, changes } = await deps.operations.getOperation(ctx, id);
      return operationDetailResponse(entry, changes);
    },
  );
}
