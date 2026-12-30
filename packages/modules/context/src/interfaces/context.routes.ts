import {
  contextResolveSchema,
  type ContextItemResponse,
  type ContextResolveResponse,
} from "@corekg/contracts";
import { AppError, getRequestContext, type AppServer } from "@corekg/framework";
import type { ContextService } from "../application/context-service.js";
import type { ContextAuthenticator, NamespaceDirectoryLike } from "./excel.routes.js";

export interface ContextRouteDeps {
  service: ContextService;
  authenticator: ContextAuthenticator;
  spaces: NamespaceDirectoryLike;
}

export function registerContextRoutes(app: AppServer, deps: ContextRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/context/resolve", { preHandler: authenticate }, async (request) => {
    const parsed = contextResolveSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    const principal = principalOf(request);
    const subjectId = principal.kind === "api_key" ? principal.apiKeyId : principal.userId;
    if (subjectId === undefined) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
    const body = parsed.data;
    const [namespaceId] = await deps.spaces.resolve(
      principal.orgId,
      [body.namespace_id],
    );
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    const resolved = await deps.service.resolve({
      orgId: principal.orgId,
      namespaceId,
      subject: { type: principal.kind, id: subjectId },
      task: {
        type: body.task.type,
        subjects: body.task.subjects,
        ...(body.task.requirements === undefined
          ? {}
          : { requirements: body.task.requirements }),
      },
      ...(body.max_tokens === undefined ? {} : { maxTokens: body.max_tokens }),
    });

    const publicIds = await deps.spaces.publicIds(
      principal.orgId,
      [...new Set(resolved.items.map((item) => item.namespaceId))],
    );
    const items: ContextItemResponse[] = resolved.items.map((item) => {
      const namespacePublicId = publicIds.get(item.namespaceId) ?? "";
      if (item.kind === "qa") {
        return {
          type: "qa",
          ref_public_id: item.qaPublicId,
          namespace_id: namespacePublicId,
          question: item.question,
          content: item.content,
          ...(item.sourceDocumentPublicId === undefined
            ? {}
            : { source_document_public_id: item.sourceDocumentPublicId }),
          ...(item.sourceSheetPublicId === undefined
            ? {}
            : { source_sheet_public_id: item.sourceSheetPublicId }),
          ...(item.sourceRow === undefined ? {} : { source_row: item.sourceRow }),
          score: item.score,
        };
      }
      return {
        type: "passage",
        ref_public_id: item.passagePublicId,
        namespace_id: namespacePublicId,
        document_public_id: item.documentPublicId,
        document_version_public_id: item.documentVersionPublicId,
        content: item.content,
        score: item.score,
        evidence: item.evidence.map((evidence) => ({
          public_id: evidence.publicId,
          type: evidence.type,
          page: evidence.page,
          block_id: evidence.blockId,
        })),
      };
    });
    const response: ContextResolveResponse = {
      items,
      total_tokens: resolved.totalTokens,
      dropped_items: resolved.droppedItems,
      degraded: resolved.degraded,
      trace_id: getRequestContext()?.traceId ?? "",
    };
    return response;
  });
}
