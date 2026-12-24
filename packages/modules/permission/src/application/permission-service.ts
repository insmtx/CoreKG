import type { AclAction, Id, ResourceType } from "@corekg/shared";
import type { PermissionRepository } from "./ports.js";
import type { CheckInput, Decision, Subject, VisibleSet } from "../domain/permission.js";

export interface VisibleIdsInput {
  subject: Subject;
  namespaceIds?: Id[];
  action: AclAction;
  resourceType: ResourceType;
}

/**
 * RBAC + resource ACL decision core. Fixed precedence:
 * API-key scope → cross-namespace → explicit deny → explicit allow → role allow → deny.
 */
export class PermissionService {
  constructor(private readonly repo: PermissionRepository) {}

  async check(input: CheckInput): Promise<Decision> {
    const { subject, resource, action } = input;
    const namespaceId = resource.namespaceId;
    if (namespaceId === undefined) {
      return deny("namespace_missing");
    }
    const reachable = subject.namespaceIds;

    if (subject.type === "api_key") {
      const inScope = await this.repo.hasApiKeyScope(subject.id, namespaceId, action);
      if (!inScope) {
        return deny("api_key_scope");
      }
    }

    if (!reachable.includes(namespaceId)) {
      return deny("cross_space");
    }

    const acl = await this.repo.findAcl({
      orgId: subject.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      namespaceId,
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

    if (action === "read" && (await this.repo.isCompanyScope(subject.orgId, namespaceId))) {
      return { allowed: true, reason: "space_company_scope", matchedRule: { type: "default" } };
    }

    const roleId = await this.repo.findAllowingRole(
      subject.orgId,
      subject.type,
      subject.id,
      namespaceId,
      action,
      resource.type,
    );
    if (roleId !== undefined) {
      return { allowed: true, reason: "role_allow", matchedRule: { type: "role", id: roleId } };
    }

    return deny("no_matching_rule");
  }

  /** Namespaces the subject can reach, used to build the subject before `check`. */
  async reachableNamespaceIds(input: {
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

  /**
   * Candidate visible spaces filtered through `check`, so API key scopes and
   * explicit denies still apply to list-style reads.
   */
  async readableNamespaceIds(input: {
    orgId: Id;
    subjectType: "user" | "api_key" | "service_account";
    subjectId: Id;
    action: AclAction;
  }): Promise<Id[]> {
    const candidates = await this.reachableNamespaceIds(input);
    const subject: Subject = {
      type: input.subjectType,
      id: input.subjectId,
      orgId: input.orgId,
      namespaceIds: candidates,
    };
    const readable: Id[] = [];
    for (const namespaceId of candidates) {
      const decision = await this.check({
        subject,
        resource: { type: "space", id: namespaceId, namespaceId },
        action: input.action,
      });
      if (decision.allowed) {
        readable.push(namespaceId);
      }
    }
    return readable;
  }

  async reachableSpaceIds(input: {
    orgId: Id;
    subjectType: "user" | "api_key" | "service_account";
    subjectId: Id;
    action: AclAction;
  }): Promise<Id[]> {
    return this.reachableNamespaceIds(input);
  }

  async visibleIds(input: VisibleIdsInput): Promise<VisibleSet> {
    const { subject, action, resourceType } = input;
    const reachable = new Set(
      await this.repo.listVisibleSpaces(subject.orgId, subject.type, subject.id, action),
    );
    const candidateIds = input.namespaceIds ?? [];
    const subjectIds = subject.namespaceIds;
    const namespaceIds = candidateIds.filter(
      (namespaceId) => subjectIds.includes(namespaceId) && reachable.has(namespaceId),
    );
    if (namespaceIds.length === 0) {
      return { namespaceIds: [], resourceIds: [], truncated: false };
    }
    const { allow, deny } = await this.repo.listAclResourceIds({
      orgId: subject.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      namespaceIds,
      resourceType,
      action,
    });
    const denied = new Set(deny);
    return {
      namespaceIds,
      resourceIds: allow.filter((id) => !denied.has(id)),
      // shortcut: per-resource subject counts are not materialized yet, so the
      // >1000 subject truncation flag is always false; revisit with item 10.
      truncated: false,
    };
  }

  /**
   * Explicit denies for a resource type in already-visible namespaces. Retrieval
   * pushes these ids into SQL because `visibleIds` keeps only the allow set.
   */
  async deniedResourceIds(input: VisibleIdsInput): Promise<Id[]> {
    const namespaceIds = input.namespaceIds ?? [];
    if (namespaceIds.length === 0) {
      return [];
    }
    const { deny } = await this.repo.listAclResourceIds({
      orgId: input.subject.orgId,
      subjectType: input.subject.type,
      subjectId: input.subject.id,
      namespaceIds,
      resourceType: input.resourceType,
      action: input.action,
    });
    return deny;
  }

  /**
   * Explicit allows minus explicit denies for a resource type in the given
   * namespaces; reachability is the caller's job (pushed to SQL via ACL rows).
   */
  async explicitAllowResourceIds(input: VisibleIdsInput): Promise<Id[]> {
    const namespaceIds = input.namespaceIds ?? [];
    if (namespaceIds.length === 0) {
      return [];
    }
    const { allow, deny } = await this.repo.listAclResourceIds({
      orgId: input.subject.orgId,
      subjectType: input.subject.type,
      subjectId: input.subject.id,
      namespaceIds,
      resourceType: input.resourceType,
      action: input.action,
    });
    const denied = new Set(deny);
    return allow.filter((id) => !denied.has(id));
  }

  /** Department chain and company scope inherited by the caller's ACL subjects. */
  async subjectScope(input: {
    orgId: Id;
    subjectType: "user" | "api_key" | "service_account";
    subjectId: Id;
  }): Promise<{ departmentIds: Id[]; companyId: Id }> {
    const departmentIds = await this.repo.listSubjectDepartments(
      input.orgId,
      input.subjectType,
      input.subjectId,
    );
    return { departmentIds, companyId: input.orgId };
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
