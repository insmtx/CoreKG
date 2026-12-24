import { AppError, writeAuditLog } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Namespace, Organization, Principal, User } from "../domain/tenancy.js";
import { requireSysAdmin } from "./admin-policy.js";
import type { TenancyRepository, TenancyTrx } from "./ports.js";
import type { SpaceAccessActor, SpaceAccessPort } from "./space-access.js";

export interface Whoami {
  user: User;
  org: Organization;
  roles: string[];
  namespaces: Namespace[];
}

export interface NamespaceAclDto {
  public_scope: "company" | "custom";
  manager_ids: string[];
  scope_ids: string[];
}

export interface CreateNamespaceInput {
  name: string;
  description?: string;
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
    const [user, org, allNamespaces] = await Promise.all([
      this.repo.getUser(principal.userId),
      this.repo.getOrganization(principal.orgId),
      this.repo.listNamespaces(principal.orgId),
    ]);
    if (user === undefined) {
      throw new AppError("unauthenticated", 401, "user not found");
    }
    if (org === undefined) {
      throw new AppError("unauthenticated", 401, "organization not found");
    }
    // Roles arrive with the permission module (task 4); v1 has none yet.
    return {
      user,
      org,
      roles: [],
      namespaces: await this.filterVisible(principal, allNamespaces),
    };
  }

  async renameOrganization(principal: Principal, name: string): Promise<Organization> {
    requireSysAdmin(principal);
    const org = await this.repo.renameOrganization(principal.orgId, name);
    if (org === undefined) {
      throw new AppError("not_found", 404, "organization not found");
    }
    return org;
  }

  async listNamespaces(principal: Principal): Promise<Namespace[]> {
    const namespaces = await this.repo.listNamespaces(principal.orgId);
    return this.filterVisible(principal, namespaces);
  }

  async createNamespace(
    principal: Principal,
    input: CreateNamespaceInput,
  ): Promise<Namespace> {
    return this.insertNamespace(principal.orgId, input, principal.userId);
  }

  /** Used by compatibility writers that have internal ids rather than a principal. */
  async createNamespaceFor(
    orgId: Id,
    input: CreateNamespaceInput,
    creatorUserId?: Id,
  ): Promise<Namespace> {
    return this.insertNamespace(orgId, input, creatorUserId);
  }

  /** Internal ids the caller may write, for `is_admin` on namespace DTOs. */
  async writableNamespaceIds(principal: Principal): Promise<Id[]> {
    if (this.access === undefined) {
      return [];
    }
    return this.access.writableSpaceIds({ orgId: principal.orgId, actor: actorOf(principal) });
  }

  /**
   * Resolves namespace public ids to internal ids in input order. Unknown or
   * cross-org ids fail as one not_found, so callers cannot probe existence.
   */
  async resolveNamespaces(orgId: Id, publicIds: string[]): Promise<Id[]> {
    if (publicIds.length === 0) {
      return [];
    }
    const unique = [...new Set(publicIds)];
    const namespaces = await this.repo.findNamespacesByPublicIds(orgId, unique);
    if (namespaces.length !== unique.length) {
      throw new AppError("not_found", 404, "namespace not found");
    }
    const byPublicId = new Map(namespaces.map((namespace) => [namespace.publicId, namespace.id]));
    return unique.map((publicId) => byPublicId.get(publicId) as Id);
  }

  async publicIdsOf(orgId: Id, ids: Id[]): Promise<Map<Id, string>> {
    const namespaces = await this.repo.findNamespacesByIds(orgId, ids);
    return new Map(namespaces.map((namespace) => [namespace.id, namespace.publicId]));
  }

  async getNamespace(principal: Principal, publicId: string): Promise<Namespace> {
    const namespace = await this.repo.findNamespaceByPublicId(principal.orgId, publicId);
    if (namespace === undefined || !(await this.canRead(principal, namespace.id))) {
      throw new AppError("not_found", 404, "namespace not found");
    }
    return namespace;
  }

  async getNamespaceAcl(principal: Principal, publicId: string): Promise<NamespaceAclDto> {
    const namespace = await this.getNamespace(principal, publicId);
    if (this.access === undefined) {
      return { public_scope: "custom", manager_ids: [], scope_ids: [] };
    }
    const acl = await this.access.read({ orgId: principal.orgId, namespaceId: namespace.id });
    return this.aclDto(principal.orgId, acl);
  }

  async updateNamespaceAcl(
    principal: Principal,
    publicId: string,
    input: { scope: "company" | "custom"; managerIds: string[]; viewerIds: string[] },
  ): Promise<NamespaceAclDto> {
    const namespace = await this.getNamespace(principal, publicId);
    if (this.access === undefined) {
      throw new AppError("not_implemented", 501, "namespace_acl_unavailable");
    }
    await this.assertWritable(principal, namespace.id);
    const publicIds = [...new Set([...input.managerIds, ...input.viewerIds])];
    const userIds = await this.repo.findUserIdsByEmployeePublicIds(principal.orgId, publicIds);
    if (userIds.size !== publicIds.length) {
      throw new AppError("invalid_argument", 400, "unknown member id");
    }
    const acl = await this.access.write({
      orgId: principal.orgId,
      namespaceId: namespace.id,
      actor: actorOf(principal),
      scope: input.scope,
      managerUserIds: [...new Set(input.managerIds)].map((id) => userIds.get(id) as Id),
      viewerUserIds: [...new Set(input.viewerIds)].map((id) => userIds.get(id) as Id),
    });
    return this.aclDto(principal.orgId, acl);
  }

  async updateNamespace(
    principal: Principal,
    publicId: string,
    patch: { name?: string; description?: string },
  ): Promise<Namespace> {
    const existing = await this.getNamespace(principal, publicId);
    await this.assertWritable(principal, existing.id);
    let namespace: Namespace | undefined;
    try {
      namespace = await this.withNamespaceTransaction(
        (repo) => repo.updateNamespace(principal.orgId, publicId, patch),
        async (updated, trx) => {
          if (updated === undefined) return;
          await writeAuditLog(trx, {
            orgId: principal.orgId,
            namespaceId: updated.id,
            actorId: principal.userId,
            action: "namespace.updated",
            resourceType: "namespace",
            resourceId: updated.id,
            before: { name: existing.name, description: existing.description },
            after: { name: updated.name, description: updated.description },
          });
        },
      );
    } catch (error) {
      throw mapUniqueViolation(error);
    }
    if (namespace === undefined) {
      throw new AppError("not_found", 404, "namespace not found");
    }
    return namespace;
  }

  async archiveNamespace(principal: Principal, publicId: string): Promise<void> {
    const existing = await this.getNamespace(principal, publicId);
    await this.assertWritable(principal, existing.id);
    const archived = await this.withNamespaceTransaction(
      (repo) => repo.archiveNamespace(principal.orgId, publicId),
      async (result, trx) => {
        if (!result) return;
        await writeAuditLog(trx, {
          orgId: principal.orgId,
          namespaceId: existing.id,
          actorId: principal.userId,
          action: "namespace.archived",
          resourceType: "namespace",
          resourceId: existing.id,
          before: { name: existing.name, status: "active" },
          after: { name: existing.name, status: "archived" },
        });
      },
    );
    if (!archived) {
      throw new AppError("not_found", 404, "namespace not found");
    }
  }

  async archiveNamespaceById(orgId: Id, namespaceId: Id): Promise<void> {
    const archived = await this.withNamespaceTransaction(
      (repo) => repo.archiveNamespaceById(orgId, namespaceId),
      async (result, trx) => {
        if (!result) return;
        await writeAuditLog(trx, {
          orgId,
          namespaceId,
          actorId: null,
          action: "namespace.archived",
          resourceType: "namespace",
          resourceId: namespaceId,
          after: { status: "archived" },
        });
      },
    );
    if (!archived) {
      throw new AppError("not_found", 404, "namespace not found");
    }
  }

  private async withNamespaceTransaction<T>(
    run: (repo: TenancyRepository) => Promise<T>,
    audit: (result: T, trx: TenancyTrx) => Promise<void>,
  ): Promise<T> {
    if (this.repo.runInTransaction === undefined) {
      // Fakes without transaction support skip audit; runtime PostgreSQL always
      // implements runInTransaction.
      return run(this.repo);
    }
    return this.repo.runInTransaction(async (repo, trx) => {
      const result = await run(repo);
      await audit(result, trx);
      return result;
    });
  }

  private async insertNamespace(
    orgId: Id,
    input: CreateNamespaceInput,
    creatorUserId?: Id,
  ): Promise<Namespace> {
    let namespace: Namespace;
    try {
      namespace = await this.withNamespaceTransaction(
        (repo) =>
          repo.createNamespace({
            orgId,
            name: input.name,
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(creatorUserId === undefined ? {} : { createdBy: creatorUserId }),
          }),
        async (created, trx) => {
          await writeAuditLog(trx, {
            orgId,
            namespaceId: created.id,
            actorId: creatorUserId ?? null,
            action: "namespace.created",
            resourceType: "namespace",
            resourceId: created.id,
            after: {
              public_id: created.publicId,
              name: created.name,
              description: created.description,
            },
          });
        },
      );
    } catch (error) {
      throw mapUniqueViolation(error);
    }
    if (this.access !== undefined && creatorUserId !== undefined) {
      await this.access.bindCreator({ orgId, namespaceId: namespace.id, userId: creatorUserId });
    }
    return namespace;
  }

  private async filterVisible(principal: Principal, namespaces: Namespace[]): Promise<Namespace[]> {
    if (this.access === undefined) {
      return namespaces;
    }
    const visible = new Set(
      await this.access.visibleSpaceIds({ orgId: principal.orgId, actor: actorOf(principal) }),
    );
    return namespaces.filter((namespace) => visible.has(namespace.id));
  }

  private async canRead(principal: Principal, namespaceId: Id): Promise<boolean> {
    if (this.access === undefined) {
      return true;
    }
    const visible = await this.access.visibleSpaceIds({
      orgId: principal.orgId,
      actor: actorOf(principal),
    });
    return visible.includes(namespaceId);
  }

  private async assertWritable(principal: Principal, namespaceId: Id): Promise<void> {
    if (this.access === undefined) {
      return;
    }
    const writable = await this.access.writableSpaceIds({
      orgId: principal.orgId,
      actor: actorOf(principal),
    });
    if (!writable.includes(namespaceId)) {
      throw new AppError("forbidden", 403, "namespace_write_denied");
    }
  }

  private async aclDto(
    orgId: Id,
    acl: { scope: "company" | "custom"; managerUserIds: Id[]; viewerUserIds: Id[] },
  ): Promise<NamespaceAclDto> {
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
}

function actorOf(principal: Principal): SpaceAccessActor {
  return {
    kind: principal.kind,
    userId: principal.userId,
    ...(principal.apiKeyId === undefined ? {} : { apiKeyId: principal.apiKeyId }),
  };
}

function mapUniqueViolation(error: unknown): unknown {
  // The namespace name indexes are the source of truth for duplicates.
  if ((error as { code?: string }).code === "23505") {
    return new AppError("conflict", 409, "namespace name already exists");
  }
  return error;
}
