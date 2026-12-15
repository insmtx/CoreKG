import { AppError } from "@corekg/framework";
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
  /** @deprecated use namespaceId */
  spaceId?: Id;
}

function namespaceIdOf(input: NamespaceRef): Id {
  const id = input.namespaceId ?? input.spaceId;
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
    return this.permission.reachableSpaceIds({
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
        subject: { ...subject, orgId: input.orgId, namespaceIds: visible, spaceIds: visible },
        resource: { type: "space", id: namespaceId, namespaceId, spaceId: namespaceId },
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
    spaceId?: Id;
    userId: Id;
  }): Promise<void> {
    const namespaceId = namespaceIdOf(input);
    await this.repo.setSpaceAccess(input.orgId, namespaceId, {
      scope: "custom",
      managerUserIds: [input.userId],
      viewerUserIds: [],
    });
  }

  async read(input: { orgId: Id; namespaceId?: Id; spaceId?: Id }): Promise<SpaceAcl> {
    const namespaceId = namespaceIdOf(input);
    const [scope, bindings] = await Promise.all([
      this.repo.getSpaceScope(input.orgId, namespaceId),
      this.repo.listSpaceUserRoles(input.orgId, namespaceId),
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

  async write(input: {
    orgId: Id;
    namespaceId?: Id;
    spaceId?: Id;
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
    const reachable = await this.permission.reachableSpaceIds({
      orgId: input.orgId,
      subjectType: subject.type,
      subjectId: subject.id,
      action: "write",
    });
    const decision = await this.permission.check({
      subject: { ...subject, orgId: input.orgId, namespaceIds: reachable, spaceIds: reachable },
      resource: { type: "space", id: namespaceId, namespaceId, spaceId: namespaceId },
      action: "write",
    });
    if (!decision.allowed) {
      throw new AppError("forbidden", 403, "space_write_denied");
    }
    await this.repo.setSpaceAccess(input.orgId, namespaceId, {
      scope: input.scope,
      managerUserIds: input.managerUserIds,
      viewerUserIds: input.viewerUserIds,
    });
    return this.read({ orgId: input.orgId, namespaceId });
  }
}
