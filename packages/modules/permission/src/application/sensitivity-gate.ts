import { AppError } from "@corekg/framework";
import type { Id, ResourceType } from "@corekg/shared";
import { createAuthorizer, type Authorizer, type AuthorizerPrincipal } from "./authorizer.js";
import type { PermissionService } from "./permission-service.js";
import type { Subject } from "../domain/permission.js";

export const SENSITIVITY_LEVELS = [
  "public",
  "internal",
  "confidential",
  "restricted",
] as const;

export type SensitivityLevel = (typeof SENSITIVITY_LEVELS)[number];

/**
 * Read scope for one namespace, built for SQL pushdown. Consumers must apply
 * the qualified predicate
 * `sensitivity = any(levels) or (sensitivity = 'restricted' and id = any(restrictedAllowIds))`.
 * `restricted` enters `levels` only for `sys_admin`; everyone else reaches
 * restricted files exclusively through `restrictedAllowIds` (explicit allow
 * minus explicit deny). The ids branch is restricted-only: ACL rows carry no
 * sensitivity, so an allowed id on a `confidential` file must NOT widen a
 * non-writer's list reads — confidential stays gated by `levels` alone.
 */
export interface SensitivityReadScope {
  levels: SensitivityLevel[];
  /** File ids readable *as restricted*; not a general readable-id list. */
  restrictedAllowIds: Id[];
}

export interface RequireReadInput {
  principal: AuthorizerPrincipal;
  namespaceId: number;
  sensitivity: SensitivityLevel;
  resourceType: ResourceType;
  resourceId?: Id;
}

export interface ReadScopeInput {
  principal: AuthorizerPrincipal;
  namespaceId: number;
  action: "read" | "write";
}

export interface SensitivityGate {
  /** Throws 403 unless the principal may read content at `sensitivity`. */
  requireRead(input: RequireReadInput): Promise<void>;
  /** Read scope for list/search; throws 403 when the namespace is unreachable. */
  readScope(input: ReadScopeInput): Promise<SensitivityReadScope>;
}

export function createSensitivityGate(permission: PermissionService): SensitivityGate {
  const authorizer = createAuthorizer(permission);

  function subjectOf(principal: AuthorizerPrincipal, namespaceId: number): Subject {
    const type = principal.kind === "api_key" ? "api_key" : "user";
    const subjectId = type === "api_key" ? principal.apiKeyId : principal.userId;
    if (subjectId === undefined) {
      throw new AppError("permission_denied", 403, "api_key_required");
    }
    return { type, id: subjectId, orgId: principal.orgId, namespaceIds: [namespaceId] };
  }

  /** True when the authorizer grants the action, false on 403; other errors rethrow. */
  async function grants(
    source: Authorizer,
    principal: AuthorizerPrincipal,
    action: "read" | "write",
    namespaceId: number,
  ): Promise<boolean> {
    try {
      await source.require({
        principal,
        action,
        resourceType: "space",
        resourceId: namespaceId,
        namespaceId,
      });
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === "permission_denied") {
        return false;
      }
      throw error;
    }
  }

  function restrictedAllowIds(principal: AuthorizerPrincipal, namespaceId: number) {
    return permission.explicitAllowResourceIds({
      subject: subjectOf(principal, namespaceId),
      namespaceIds: [namespaceId],
      action: "read",
      resourceType: "file",
    });
  }

  return {
    async requireRead(input) {
      const { principal, namespaceId, sensitivity } = input;
      if (sensitivity === "confidential") {
        await authorizer.require({
          principal,
          action: "write",
          resourceType: "space",
          resourceId: namespaceId,
          namespaceId,
        });
        return;
      }
      await authorizer.require({
        principal,
        action: "read",
        resourceType: "space",
        resourceId: namespaceId,
        namespaceId,
      });
      if (sensitivity === "public" || sensitivity === "internal") {
        return;
      }
      // restricted (unknown values fail closed here too)
      if (principal.sysRole === "sys_admin") {
        return;
      }
      const resourceId = input.resourceId;
      if (resourceId === undefined) {
        throw new AppError("permission_denied", 403, "restricted_requires_resource_id");
      }
      const allowed = await restrictedAllowIds(principal, namespaceId);
      if (!allowed.includes(resourceId)) {
        throw new AppError("permission_denied", 403, "restricted_not_allowed");
      }
      await authorizer.require({
        principal,
        action: "read",
        resourceType: "file",
        resourceId,
        namespaceId,
      });
    },

    async readScope(input) {
      const { principal, namespaceId, action } = input;
      await authorizer.require({
        principal,
        action,
        resourceType: "space",
        resourceId: namespaceId,
        namespaceId,
      });
      const levels: SensitivityLevel[] = ["public", "internal"];
      const canWrite =
        action === "write" || (await grants(authorizer, principal, "write", namespaceId));
      if (canWrite) {
        levels.push("confidential");
      }
      if (principal.sysRole === "sys_admin") {
        levels.push("restricted");
        return { levels, restrictedAllowIds: [] };
      }
      return { levels, restrictedAllowIds: await restrictedAllowIds(principal, namespaceId) };
    },
  };
}
