import type { AclAction, Id, ResourceType } from "@corekg/shared";
import { AppError } from "@corekg/framework";
import type { PermissionService } from "./permission-service.js";

/** Caller shape common to tenancy principals; api keys act as their key. */
export interface AuthorizerPrincipal {
  kind: "user" | "api_key";
  userId: Id;
  orgId: Id;
  apiKeyId?: Id | undefined;
}

export interface AuthorizeInput {
  principal: AuthorizerPrincipal;
  action: AclAction;
  resourceType: ResourceType;
  resourceId: Id;
  namespaceId?: Id;
  /** @deprecated use namespaceId */
  spaceId?: Id;
}

export interface Authorizer {
  /** Throws 403 unless the caller may act on the resource in that namespace. */
  require(input: AuthorizeInput): Promise<void>;
}

export function createAuthorizer(service: PermissionService): Authorizer {
  return {
    async require(input) {
      const namespaceId = input.namespaceId ?? input.spaceId;
      if (namespaceId === undefined) {
        throw new AppError("invalid_argument", 400, "namespace_id_required");
      }
      const type = input.principal.kind === "api_key" ? "api_key" : "user";
      const subjectId =
        type === "api_key" ? input.principal.apiKeyId : input.principal.userId;
      if (subjectId === undefined) {
        throw new AppError("permission_denied", 403, "api_key_required");
      }
      const namespaceIds = await service.reachableSpaceIds({
        orgId: input.principal.orgId,
        subjectType: type,
        subjectId,
        action: input.action,
      });
      const decision = await service.check({
        subject: { type, id: subjectId, orgId: input.principal.orgId, namespaceIds, spaceIds: namespaceIds },
        resource: {
          type: input.resourceType,
          id: input.resourceId,
          namespaceId,
          spaceId: namespaceId,
        },
        action: input.action,
      });
      if (!decision.allowed) {
        throw new AppError("permission_denied", 403, decision.reason);
      }
    },
  };
}
