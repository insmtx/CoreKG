import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Organization, Principal, Space, SpaceType, User, Workspace } from "../domain/tenancy.js";
import { requireSysAdmin } from "./admin-policy.js";
import type { TenancyRepository } from "./ports.js";
import type { SpaceAccessActor, SpaceAccessPort } from "./space-access.js";

export interface Whoami {
  user: User;
  org: Organization;
  roles: string[];
  spaces: Space[];
}

export interface SpaceAclDto {
  public_scope: "company" | "custom";
  manager_ids: string[];
  scope_ids: string[];
}

export class TenancyService {
  constructor(
    private readonly repo: TenancyRepository,
    private readonly access?: SpaceAccessPort,
  ) {}

  authenticate(keyHash: string): Promise<Principal | undefined> {
    return this.repo.findPrincipalByKeyHash(keyHash);
  }

  async whoami(principal: Principal): Promise<Whoami> {
    const [user, org, allSpaces] = await Promise.all([
      this.repo.getUser(principal.userId),
      this.repo.getOrganization(principal.orgId),
      this.repo.listSpaces(principal.orgId),
    ]);
    if (user === undefined) {
      throw new AppError("unauthenticated", 401, "user not found");
    }
    if (org === undefined) {
      throw new AppError("unauthenticated", 401, "organization not found");
    }
    // Roles arrive with the permission module (task 4); v1 has none yet.
    return { user, org, roles: [], spaces: await this.filterVisible(principal, allSpaces) };
  }

  async renameOrganization(principal: Principal, name: string): Promise<Organization> {
    requireSysAdmin(principal);
    const org = await this.repo.renameOrganization(principal.orgId, name);
    if (org === undefined) {
      throw new AppError("not_found", 404, "organization not found");
    }
    return org;
  }

  listWorkspaces(orgId: Id): Promise<Workspace[]> {
    return this.repo.listWorkspaces(orgId);
  }

  createWorkspace(orgId: Id, name: string): Promise<Workspace> {
    return this.repo.createWorkspace(orgId, name);
  }

  async listSpaces(principal: Principal, workspacePublicId: string | undefined): Promise<Space[]> {
    const spaces =
      workspacePublicId === undefined
        ? await this.repo.listSpaces(principal.orgId)
        : await this.repo
            .findWorkspaceByPublicId(principal.orgId, workspacePublicId)
            .then((workspace) => {
              if (workspace === undefined) {
                throw new AppError("not_found", 404, "workspace not found");
              }
              return this.repo.listSpaces(principal.orgId, workspace.id);
            });
    return this.filterVisible(principal, spaces);
  }

  /** Internal ids the caller may write, for `is_admin` on space DTOs. */
  async writableSpaceIds(principal: Principal): Promise<Id[]> {
    if (this.access === undefined) {
      return [];
    }
    return this.access.writableSpaceIds({ orgId: principal.orgId, actor: actorOf(principal) });
  }

  /**
   * Resolves space public ids to internal ids in input order. Unknown or
   * cross-org ids fail as one not_found, so callers cannot probe existence.
   */
  async resolveSpaces(orgId: Id, publicIds: string[]): Promise<Id[]> {
    if (publicIds.length === 0) {
      return [];
    }
    const unique = [...new Set(publicIds)];
    const spaces = await this.repo.findSpacesByPublicIds(orgId, unique);
    if (spaces.length !== unique.length) {
      throw new AppError("not_found", 404, "space not found");
    }
    const byPublicId = new Map(spaces.map((space) => [space.publicId, space.id]));
    return unique.map((publicId) => byPublicId.get(publicId) as Id);
  }

  async publicIdsOf(orgId: Id, ids: Id[]): Promise<Map<Id, string>> {
    const spaces = await this.repo.findSpacesByIds(orgId, ids);
    return new Map(spaces.map((space) => [space.id, space.publicId]));
  }

  async createSpace(
    orgId: Id,
    input: {
      workspacePublicId: string;
      name: string;
      type: SpaceType;
      description?: string;
      dataSourceType?: string;
      dataSourceSubtype?: string;
    },
    creatorUserId?: Id,
  ): Promise<Space> {
    const workspace = await this.requireWorkspace(orgId, input.workspacePublicId);
    const space = await this.repo.createSpace({
      orgId,
      workspaceId: workspace.id,
      name: input.name,
      type: input.type,
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.dataSourceType === undefined ? {} : { dataSourceType: input.dataSourceType }),
      ...(input.dataSourceSubtype === undefined
        ? {}
        : { dataSourceSubtype: input.dataSourceSubtype }),
    });
    if (this.access !== undefined && creatorUserId !== undefined) {
      await this.access.bindCreator({ orgId, spaceId: space.id, userId: creatorUserId });
    }
    return space;
  }

  async getSpace(principal: Principal, publicId: string): Promise<Space> {
    const space = await this.repo.findSpaceByPublicId(principal.orgId, publicId);
    if (space === undefined || !(await this.canRead(principal, space.id))) {
      throw new AppError("not_found", 404, "space not found");
    }
    return space;
  }

  async getSpaceAcl(principal: Principal, publicId: string): Promise<SpaceAclDto> {
    const space = await this.getSpace(principal, publicId);
    if (this.access === undefined) {
      return { public_scope: "custom", manager_ids: [], scope_ids: [] };
    }
    const acl = await this.access.read({ orgId: principal.orgId, spaceId: space.id });
    return this.aclDto(principal.orgId, acl);
  }

  async updateSpaceAcl(
    principal: Principal,
    publicId: string,
    input: { scope: "company" | "custom"; managerIds: string[]; viewerIds: string[] },
  ): Promise<SpaceAclDto> {
    const space = await this.getSpace(principal, publicId);
    if (this.access === undefined) {
      throw new AppError("not_implemented", 501, "space_acl_unavailable");
    }
    const publicIds = [...new Set([...input.managerIds, ...input.viewerIds])];
    const userIds = await this.repo.findUserIdsByEmployeePublicIds(principal.orgId, publicIds);
    if (userIds.size !== publicIds.length) {
      throw new AppError("invalid_argument", 400, "unknown member id");
    }
    const acl = await this.access.write({
      orgId: principal.orgId,
      spaceId: space.id,
      actor: actorOf(principal),
      scope: input.scope,
      managerUserIds: [...new Set(input.managerIds)].map((id) => userIds.get(id) as Id),
      viewerUserIds: [...new Set(input.viewerIds)].map((id) => userIds.get(id) as Id),
    });
    return this.aclDto(principal.orgId, acl);
  }

  async updateSpace(
    principal: Principal,
    publicId: string,
    patch: { name?: string; description?: string },
  ): Promise<Space> {
    const existing = await this.getSpace(principal, publicId);
    await this.assertWritable(principal, existing.id);
    const space = await this.repo.updateSpace(principal.orgId, publicId, patch);
    if (space === undefined) {
      throw new AppError("not_found", 404, "space not found");
    }
    return space;
  }

  async archiveSpace(principal: Principal, publicId: string): Promise<void> {
    const existing = await this.getSpace(principal, publicId);
    await this.assertWritable(principal, existing.id);
    const archived = await this.repo.archiveSpace(principal.orgId, publicId);
    if (!archived) {
      throw new AppError("not_found", 404, "space not found");
    }
  }

  async archiveSpaceById(orgId: Id, spaceId: Id): Promise<void> {
    const archived = await this.repo.archiveSpaceById(orgId, spaceId);
    if (!archived) {
      throw new AppError("not_found", 404, "space not found");
    }
  }

  private async filterVisible(principal: Principal, spaces: Space[]): Promise<Space[]> {
    if (this.access === undefined) {
      return spaces;
    }
    const visible = new Set(
      await this.access.visibleSpaceIds({ orgId: principal.orgId, actor: actorOf(principal) }),
    );
    return spaces.filter((space) => visible.has(space.id));
  }

  private async canRead(principal: Principal, spaceId: Id): Promise<boolean> {
    if (this.access === undefined) {
      return true;
    }
    const visible = await this.access.visibleSpaceIds({
      orgId: principal.orgId,
      actor: actorOf(principal),
    });
    return visible.includes(spaceId);
  }

  private async assertWritable(principal: Principal, spaceId: Id): Promise<void> {
    if (this.access === undefined) {
      return;
    }
    const writable = await this.access.writableSpaceIds({
      orgId: principal.orgId,
      actor: actorOf(principal),
    });
    if (!writable.includes(spaceId)) {
      throw new AppError("forbidden", 403, "space_write_denied");
    }
  }

  private async aclDto(
    orgId: Id,
    acl: { scope: "company" | "custom"; managerUserIds: Id[]; viewerUserIds: Id[] },
  ): Promise<SpaceAclDto> {
    const employeeIds = await this.repo.findEmployeePublicIdsByUserIds(orgId, [
      ...acl.managerUserIds,
      ...acl.viewerUserIds,
    ]);
    return {
      public_scope: acl.scope,
      manager_ids: acl.managerUserIds
        .map((id) => employeeIds.get(id))
        .filter((id): id is string => id !== undefined),
      scope_ids: acl.viewerUserIds
        .map((id) => employeeIds.get(id))
        .filter((id): id is string => id !== undefined),
    };
  }

  private async requireWorkspace(orgId: Id, publicId: string): Promise<Workspace> {
    const workspace = await this.repo.findWorkspaceByPublicId(orgId, publicId);
    if (workspace === undefined) {
      throw new AppError("not_found", 404, "workspace not found");
    }
    return workspace;
  }
}

function actorOf(principal: Principal): SpaceAccessActor {
  return {
    kind: principal.kind,
    userId: principal.userId,
    ...(principal.apiKeyId === undefined ? {} : { apiKeyId: principal.apiKeyId }),
  };
}
