import type { AppServer } from "@corekg/framework";
import { AppError } from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type {
  HistoryTargetType,
  ObjectHistoryService,
} from "../application/object-history-service.js";
import type { EventRevisionView, FactRevisionView } from "../application/ports.js";
import {
  issueGraphReadContext,
  pathParam,
  queryLimit,
  type Authenticator,
  type Authorizer,
} from "./http.js";
import {
  eventRevisionResponse,
  factRevisionResponse,
  publishRecordResponse,
  sourceCandidateResponse,
} from "./serializers.js";

export interface HistoryRouteDeps {
  history: ObjectHistoryService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
}

const PATHS: Record<HistoryTargetType, string> = {
  entity: "/v3/entities/:id/history",
  relation: "/v3/relations/:id/history",
  fact: "/v3/facts/:id/history",
  event: "/v3/events/:id/history",
};

/**
 * Object history routes (design §6.6, Task 2.5). The target's namespace is
 * resolved from the live row or its latest publish record; no namespace_id
 * parameter is accepted. Reads are not plugin-gated.
 */
export function registerHistoryRoutes(app: AppServer, deps: HistoryRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  for (const targetType of Object.keys(PATHS) as HistoryTargetType[]) {
    app.get(PATHS[targetType], { preHandler: authenticate }, async (request) => {
      const caller = principalOf(request);
      const publicId = pathParam(request, "id");
      const limit = queryLimit(request);
      const namespaceId = await deps.history.resolveNamespace(caller.orgId, targetType, publicId);
      if (namespaceId === undefined) {
        throw new AppError("not_found", 404, `${targetType} not found`);
      }
      const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
      const history = await deps.history.get(ctx, targetType, publicId, {
        ...(limit === undefined ? {} : { limit }),
      });
      return {
        target_type: history.targetType,
        target_public_id: publicId,
        publish_records: history.publishRecords.map(publishRecordResponse),
        revisions: history.revisions.map((view) =>
          targetType === "fact"
            ? factRevisionResponse(view as FactRevisionView)
            : eventRevisionResponse(view as EventRevisionView),
        ),
        entity_operations: history.entityOperations.map((op) => ({
          public_id: op.publicId,
          operation_type: op.operationType,
          change_action: op.changeAction,
          before_version: op.beforeVersion,
          after_version: op.afterVersion,
          revert_status: op.revertStatus,
          created_at: op.createdAt.toISOString(),
        })),
        source_candidates: history.sourceCandidates.map(sourceCandidateResponse),
      };
    });
  }
}
