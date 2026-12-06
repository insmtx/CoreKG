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

/**
 * Space-level ACL management layered on the permission core: keeps
 * `knowledge_spaces.public_scope` and the manager/viewer role bindings in sync.
 * Space lookup and member-id translation stay with tenancy.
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
    for (const spaceId of visible) {
      const decision = await this.permission.check({
        subject: { ...subject, orgId: input.orgId, spaceIds: visible },
        resource: { type: "space", id: spaceId, spaceId },
        action: "write",
      });
      if (decision.allowed) {
        writable.push(spaceId);
      }
    }
    return writable;
  }

  async bindCreator(input: { orgId: Id; spaceId: Id; userId: Id }): Promise<void> {
    await this.repo.setSpaceAccess(input.orgId, input.spaceId, {
      scope: "custom",
      managerUserIds: [input.userId],
      viewerUserIds: [],
    });
  }

  async read(input: { orgId: Id; spaceId: Id }): Promise<SpaceAcl> {
    const [scope, bindings] = await Promise.all([
      this.repo.getSpaceScope(input.orgId, input.spaceId),
      this.repo.listSpaceUserRoles(input.orgId, input.spaceId),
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
    spaceId: Id;
    actor: SpaceAclActor;
    scope: "company" | "custom";
    managerUserIds: Id[];
    viewerUserIds: Id[];
  }): Promise<SpaceAcl> {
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
      subject: { ...subject, orgId: input.orgId, spaceIds: reachable },
      resource: { type: "space", id: input.spaceId, spaceId: input.spaceId },
      action: "write",
    });
    if (!decision.allowed) {
      throw new AppError("forbidden", 403, "space_write_denied");
    }
    await this.repo.setSpaceAccess(input.orgId, input.spaceId, {
      scope: input.scope,
      managerUserIds: input.managerUserIds,
      viewerUserIds: input.viewerUserIds,
    });
    return this.read({ orgId: input.orgId, spaceId: input.spaceId });
  }
}
