import type { Id } from "@corekg/shared";
import type { PermissionRepository, ResourceAclState, ResourceAclTarget } from "./ports.js";

export interface ResourceAcl extends ResourceAclState {
  scope: "company" | "custom";
}

/**
 * Resource-level deny management layered on the permission core. Identity
 * translation (member public ids) stays with the calling module.
 */
export class ResourceAclService {
  constructor(private readonly repo: PermissionRepository) {}

  async read(target: ResourceAclTarget): Promise<ResourceAcl> {
    const namespaceId = target.namespaceId ?? target.spaceId ?? 0;
    const normalized = { ...target, namespaceId, spaceId: namespaceId };
    const [scope, state] = await Promise.all([
      this.repo.getSpaceScope(target.orgId, namespaceId),
      this.repo.listResourceAcl(normalized),
    ]);
    return { scope, ...state };
  }

  async replaceBans(
    input: ResourceAclTarget & { actorId: Id; bans: Id[] },
  ): Promise<ResourceAcl> {
    const namespaceId = input.namespaceId ?? input.spaceId ?? 0;
    await this.repo.replaceResourceBans({
      ...input,
      namespaceId,
      spaceId: namespaceId,
    });
    return this.read(input);
  }
}
