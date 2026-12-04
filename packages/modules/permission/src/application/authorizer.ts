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
  spaceId: Id;
}

export interface Authorizer {
  /** Throws 403 unless the caller may act on the resource in that space. */
  require(input: AuthorizeInput): Promise<void>;
}

export function createAuthorizer(service: PermissionService): Authorizer {
  return {
    async require(input) {
      const type = input.principal.kind === "api_key" ? "api_key" : "user";
      const subjectId =
        type === "api_key" ? input.principal.apiKeyId : input.principal.userId;
      if (subjectId === undefined) {
        throw new AppError("permission_denied", 403, "api_key_required");
      }
      const spaceIds = await service.reachableSpaceIds({
        orgId: input.principal.orgId,
        subjectType: type,
        subjectId,
        action: input.action,
      });
      const decision = await service.check({
        subject: { type, id: subjectId, orgId: input.principal.orgId, spaceIds },
        resource: {
          type: input.resourceType,
          id: input.resourceId,
          spaceId: input.spaceId,
        },
        action: input.action,
      });
      if (!decision.allowed) {
        throw new AppError("permission_denied", 403, decision.reason);
      }
    },
  };
}
