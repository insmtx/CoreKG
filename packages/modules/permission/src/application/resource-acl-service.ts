import { writeAuditLog } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { PermissionRepository, ResourceAclGrant, ResourceAclState, ResourceAclTarget } from "./ports.js";

export interface ResourceAcl extends ResourceAclState {
  scope: "company" | "custom";
}

/**
 * Resource-level deny management layered on the permission core. Identity
 * translation (member public ids) stays with the calling module.
 */
export class ResourceAclService {
  constructor(private readonly repo: PermissionRepository) {}

  private async readFrom(
    repo: PermissionRepository,
    target: ResourceAclTarget,
  ): Promise<ResourceAcl> {
    const namespaceId = target.namespaceId ?? 0;
    const normalized = { ...target, namespaceId };
    const [scope, state] = await Promise.all([
      repo.getSpaceScope(target.orgId, namespaceId),
      repo.listResourceAcl(normalized),
    ]);
    return { scope, ...state };
  }

  async read(target: ResourceAclTarget): Promise<ResourceAcl> {
    return this.readFrom(this.repo, target);
  }

  /** Upserts an explicit grant/deny for a user, department or company subject. */
  async grant(input: ResourceAclGrant): Promise<ResourceAcl> {
    const namespaceId = input.namespaceId ?? 0;
    return this.repo.runInTransaction(async (repo, trx) => {
      const before = await this.readFrom(repo, { ...input, namespaceId });
      await repo.upsertResourceAcl({ ...input, namespaceId });
      const after = await this.readFrom(repo, { ...input, namespaceId });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: namespaceId === 0 ? null : namespaceId,
        actorId: input.actorId,
        action: "resource.acl.granted",
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        before,
        after,
      });
      return after;
    });
  }

  async replaceBans(
    input: ResourceAclTarget & { actorId: Id; bans: Id[] },
  ): Promise<ResourceAcl> {
    const namespaceId = input.namespaceId ?? 0;
    return this.repo.runInTransaction(async (repo, trx) => {
      const before = await this.readFrom(repo, { ...input, namespaceId });
      await repo.replaceResourceBans({
        ...input,
        namespaceId,
      });
      const after = await this.readFrom(repo, { ...input, namespaceId });
      await writeAuditLog(trx, {
        orgId: input.orgId,
        namespaceId: namespaceId === 0 ? null : namespaceId,
        actorId: input.actorId,
        action: "resource.acl.updated",
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        before,
        after,
      });
      return after;
    });
  }
}
