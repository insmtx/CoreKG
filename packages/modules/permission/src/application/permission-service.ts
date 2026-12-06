import type { AclAction, Id, ResourceType } from "@corekg/shared";
import type { PermissionRepository } from "./ports.js";
import type { CheckInput, Decision, Subject, VisibleSet } from "../domain/permission.js";

export interface VisibleIdsInput {
  subject: Subject;
  spaceIds: Id[];
  action: AclAction;
  resourceType: ResourceType;
}

/**
 * RBAC + resource ACL decision core. Fixed precedence:
 * API-key scope → cross-space → explicit deny → explicit allow → role allow → deny.
 */
export class PermissionService {
  constructor(private readonly repo: PermissionRepository) {}

  async check(input: CheckInput): Promise<Decision> {
    const { subject, resource, action } = input;

    if (subject.type === "api_key") {
      const inScope = await this.repo.hasApiKeyScope(subject.id, resource.spaceId, action);
      if (!inScope) {
        return deny("api_key_scope");
      }
    }

    if (!subject.spaceIds.includes(resource.spaceId)) {
      return deny("cross_space");
    }

    const acl = await this.repo.findAcl({
      orgId: subject.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      spaceId: resource.spaceId,
      resourceType: resource.type,
      resourceId: resource.id,
      action,
    });
    const explicitDeny = acl.find((row) => row.effect === "deny");
    if (explicitDeny !== undefined) {
      return {
        allowed: false,
        reason: "explicit_deny",
        matchedRule: { type: "acl", id: explicitDeny.id },
      };
    }
    const explicitAllow = acl.find((row) => row.effect === "allow");
    if (explicitAllow !== undefined) {
      return {
        allowed: true,
        reason: "explicit_allow",
        matchedRule: { type: "acl", id: explicitAllow.id },
      };
    }

    if (action === "read" && (await this.repo.isCompanyScope(subject.orgId, resource.spaceId))) {
      return { allowed: true, reason: "space_company_scope", matchedRule: { type: "default" } };
    }

    const roleId = await this.repo.findAllowingRole(
      subject.orgId,
      subject.type,
      subject.id,
      resource.spaceId,
      action,
      resource.type,
    );
    if (roleId !== undefined) {
      return { allowed: true, reason: "role_allow", matchedRule: { type: "role", id: roleId } };
    }

    return deny("no_matching_rule");
  }

  /** Spaces the subject can reach, used to build the subject before `check`. */
  async reachableSpaceIds(input: {
    orgId: Id;
    subjectType: "user" | "api_key" | "service_account";
    subjectId: Id;
    action: AclAction;
  }): Promise<Id[]> {
    return this.repo.listVisibleSpaces(
      input.orgId,
      input.subjectType,
      input.subjectId,
      input.action,
    );
  }

  async visibleIds(input: VisibleIdsInput): Promise<VisibleSet> {
    const { subject, action, resourceType } = input;
    const reachable = new Set(
      await this.repo.listVisibleSpaces(subject.orgId, subject.type, subject.id, action),
    );
    const spaces = input.spaceIds.filter(
      (spaceId) => subject.spaceIds.includes(spaceId) && reachable.has(spaceId),
    );
    if (spaces.length === 0) {
      return { spaceIds: [], resourceIds: [], truncated: false };
    }
    const { allow, deny } = await this.repo.listAclResourceIds({
      orgId: subject.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      spaceIds: spaces,
      resourceType,
      action,
    });
    const denied = new Set(deny);
    return {
      spaceIds: spaces,
      resourceIds: allow.filter((id) => !denied.has(id)),
      // shortcut: per-resource subject counts are not materialized yet, so the
      // >1000 subject truncation flag is always false; revisit with item 10.
      truncated: false,
    };
  }

  /**
   * Explicit denies for a resource type in already-visible spaces. Retrieval
   * pushes these ids into SQL because `visibleIds` keeps only the allow set.
   */
  async deniedResourceIds(input: VisibleIdsInput): Promise<Id[]> {
    if (input.spaceIds.length === 0) {
      return [];
    }
    const { deny } = await this.repo.listAclResourceIds({
      orgId: input.subject.orgId,
      subjectType: input.subject.type,
      subjectId: input.subject.id,
      spaceIds: input.spaceIds,
      resourceType: input.resourceType,
      action: input.action,
    });
    return deny;
  }

  async seed(): Promise<void> {
    for (const orgId of await this.repo.listOrgIds()) {
      await this.repo.ensureSystemRoles(orgId);
      await this.repo.bindSysAdmins(orgId);
    }
  }
}

function deny(reason: string): Decision {
  return { allowed: false, reason, matchedRule: { type: "default" } };
}
