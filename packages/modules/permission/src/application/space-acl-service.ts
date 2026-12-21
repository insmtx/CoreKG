import { AppError, writeAuditLog } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { PermissionRepository } from "./ports.js";
import type { PermissionService } from "./permission-service.js";

export interface SpaceAclActor {
  kind: "user" | "api_key";
  userId: Id;
  apiKeyId?: Id;
}

export interface SpaceAcl {
  scope: "company" | "custom";
  managerUserIds: Id[];
  viewerUserIds: Id[];
}

interface NamespaceRef {
  orgId: Id;
  namespaceId?: Id;
}

function namespaceIdOf(input: NamespaceRef): Id {
  const id = input.namespaceId;
  if (id === undefined) {
    throw new AppError("invalid_argument", 400, "namespace_id_required");
  }
  return id;
}

/**
 * Namespace-level ACL management layered on the permission core: keeps
 * scope state and manager/viewer role bindings in sync. Namespace lookup and
 * member-id translation stay with tenancy.
 */
export class SpaceAclService {
  constructor(
    private readonly permission: PermissionService,
    private readonly repo: PermissionRepository,
  ) {}

  private subjectOf(actor: SpaceAclActor) {
    return actor.kind === "api_key"
      ? { type: "api_key" as const, id: actor.apiKeyId ?? actor.userId }
      : { type: "user" as const, id: actor.userId };
  }

  async visibleSpaceIds(input: { orgId: Id; actor: SpaceAclActor }): Promise<Id[]> {
    const subject = this.subjectOf(input.actor);
    return this.permission.reachableNamespaceIds({
      orgId: input.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      action: "read",
    });
  }

  async writableSpaceIds(input: { orgId: Id; actor: SpaceAclActor }): Promise<Id[]> {
    const subject = this.subjectOf(input.actor);
    const visible = await this.visibleSpaceIds(input);
    const writable: Id[] = [];
    for (const namespaceId of visible) {
      const decision = await this.permission.check({
        subject: { ...subject, orgId: input.orgId, namespaceIds: visible },
        resource: { type: "space", id: namespaceId, namespaceId },
        action: "write",
      });
      if (decision.allowed) {
        writable.push(namespaceId);
      }
    }
    return writable;
  }

  async bindCreator(input: {
    orgId: Id;
    namespaceId?: Id;
    userId: Id;
  }): Promise<void> {
    const namespaceId = namespaceIdOf(input);
    await this.repo.runInTransaction(async (repo, trx) => {
      const before = await this.readFrom(repo, input.orgId, namespaceId);
      const after = {
        scope: "custom" as const,
        managerUserIds: [input.userId],
        viewerUserIds: [],
      };
      await repo.setSpaceAccess(input.orgId, namespaceId, after);
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId,
        actorId: input.userId,
        action: "namespace.acl.updated",
        resourceType: "namespace",
        resourceId: namespaceId,
        before,
        after,
      });
    });
  }

  private async readFrom(
    repo: PermissionRepository,
    orgId: Id,
    namespaceId: Id,
  ): Promise<SpaceAcl> {
    const [scope, bindings] = await Promise.all([
      repo.getSpaceScope(orgId, namespaceId),
      repo.listSpaceUserRoles(orgId, namespaceId),
    ]);
    return {
      scope,
      managerUserIds: bindings
        .filter((binding) => binding.roleName === "manager")
        .map((binding) => binding.userId),
      viewerUserIds: bindings
        .filter((binding) => binding.roleName === "viewer")
        .map((binding) => binding.userId),
    };
  }

  async read(input: { orgId: Id; namespaceId?: Id }): Promise<SpaceAcl> {
    const namespaceId = namespaceIdOf(input);
    return this.readFrom(this.repo, input.orgId, namespaceId);
  }

  async write(input: {
    orgId: Id;
    namespaceId?: Id;
    actor: SpaceAclActor;
    scope: "company" | "custom";
    managerUserIds: Id[];
    viewerUserIds: Id[];
  }): Promise<SpaceAcl> {
    const namespaceId = namespaceIdOf(input);
    if (input.managerUserIds.length === 0) {
      throw new AppError("invalid_argument", 400, "at least one manager is required");
    }
    const subject = this.subjectOf(input.actor);
    const reachable = await this.permission.reachableNamespaceIds({
      orgId: input.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      action: "write",
    });
    const decision = await this.permission.check({
      subject: { ...subject, orgId: input.orgId, namespaceIds: reachable },
      resource: { type: "space", id: namespaceId, namespaceId },
      action: "write",
    });
    if (!decision.allowed) {
      throw new AppError("forbidden", 403, "space_write_denied");
    }
    return this.repo.runInTransaction(async (repo, trx) => {
      const before = await this.readFrom(repo, input.orgId, namespaceId);
      const after = {
        scope: input.scope,
        managerUserIds: input.managerUserIds,
        viewerUserIds: input.viewerUserIds,
      };
      await repo.setSpaceAccess(input.orgId, namespaceId, after);
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId,
        actorId: input.actor.userId,
        action: "namespace.acl.updated",
        resourceType: "namespace",
        resourceId: namespaceId,
        before,
        after,
        decision: { allowed: true, reason: decision.reason },
      });
      return this.readFrom(repo, input.orgId, namespaceId);
    });
  }
}
