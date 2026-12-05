import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Organization, Principal, Space, SpaceType, User, Workspace } from "../domain/tenancy.js";
import { requireSysAdmin } from "./admin-policy.js";
import type { TenancyRepository } from "./ports.js";

export interface Whoami {
  user: User;
  org: Organization;
  roles: string[];
  spaces: Space[];
}

export class TenancyService {
  constructor(private readonly repo: TenancyRepository) {}

  authenticate(keyHash: string): Promise<Principal | undefined> {
    return this.repo.findPrincipalByKeyHash(keyHash);
  }

  async whoami(principal: Principal): Promise<Whoami> {
    const [user, org, spaces] = await Promise.all([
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
    return { user, org, roles: [], spaces };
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

  async listSpaces(orgId: Id, workspacePublicId: string | undefined): Promise<Space[]> {
    if (workspacePublicId === undefined) {
      return this.repo.listSpaces(orgId);
    }
    const workspace = await this.requireWorkspace(orgId, workspacePublicId);
    return this.repo.listSpaces(orgId, workspace.id);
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
  ): Promise<Space> {
    const workspace = await this.requireWorkspace(orgId, input.workspacePublicId);
    return this.repo.createSpace({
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
  }

  async getSpace(orgId: Id, publicId: string): Promise<Space> {
    const space = await this.repo.findSpaceByPublicId(orgId, publicId);
    if (space === undefined) {
      throw new AppError("not_found", 404, "space not found");
    }
    return space;
  }

  async updateSpace(
    orgId: Id,
    publicId: string,
    patch: { name?: string; description?: string },
  ): Promise<Space> {
    const space = await this.repo.updateSpace(orgId, publicId, patch);
    if (space === undefined) {
      throw new AppError("not_found", 404, "space not found");
    }
    return space;
  }

  async archiveSpace(orgId: Id, publicId: string): Promise<void> {
    const archived = await this.repo.archiveSpace(orgId, publicId);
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

  private async requireWorkspace(orgId: Id, publicId: string): Promise<Workspace> {
    const workspace = await this.repo.findWorkspaceByPublicId(orgId, publicId);
    if (workspace === undefined) {
      throw new AppError("not_found", 404, "workspace not found");
    }
    return workspace;
  }
}
