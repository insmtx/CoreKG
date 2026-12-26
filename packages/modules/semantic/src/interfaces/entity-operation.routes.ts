import {
  allowAllPluginGate,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { EntityOperationService } from "../application/entity-operation-service.js";
import {
  parseBody,
  requireNamespace,
  type Authenticator,
  type Authorizer,
} from "./http.js";
import { revertBody } from "./schemas.js";

export interface EntityOperationRouteDeps {
  operations: EntityOperationService;
  authenticator: Authenticator;
  authorizer: Authorizer;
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
      const { id } = request.params as { id: string };
      const namespaceId = await deps.operations.operationNamespace(caller.orgId, id);
      await requireNamespace(deps.authorizer, caller, namespaceId, "write");
      await gate.requireEnabled(namespaceId, "semantic.graph");
      const result = await deps.operations.revert({
        operationPublicId: id,
        idempotencyKey: body.idempotency_key,
        actorId: caller.userId,
        reason: body.reason,
      });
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
          diff: conflict.diff,
        })),
      };
    },
  );
}
