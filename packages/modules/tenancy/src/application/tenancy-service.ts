import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Organization, Principal, Space, SpaceType, User, Workspace } from "../domain/tenancy.js";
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

  async createSpace(
    orgId: Id,
    input: { workspacePublicId: string; name: string; type: SpaceType },
  ): Promise<Space> {
    const workspace = await this.requireWorkspace(orgId, input.workspacePublicId);
    return this.repo.createSpace({
      orgId,
      workspaceId: workspace.id,
      name: input.name,
      type: input.type,
    });
  }

  private async requireWorkspace(orgId: Id, publicId: string): Promise<Workspace> {
    const workspace = await this.repo.findWorkspaceByPublicId(orgId, publicId);
    if (workspace === undefined) {
      throw new AppError("not_found", 404, "workspace not found");
    }
    return workspace;
  }
}
