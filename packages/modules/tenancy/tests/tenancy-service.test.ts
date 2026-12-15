import { describe, expect, it, vi } from "vitest";
import type { TenancyRepository } from "../src/application/ports.js";
import type { SpaceAccessPort } from "../src/application/space-access.js";
import { TenancyService } from "../src/application/tenancy-service.js";
import type { Namespace, Organization, User } from "../src/domain/tenancy.js";

const org: Organization = { id: 1, publicId: "org000000001", name: "Acme", status: "active" };
const user: User = {
  id: 2,
  publicId: "usr000000001",
  orgId: 1,
  email: "admin@example.com",
  phone: null,
  displayName: null,
  avatarUrl: null,
  bio: null,
  passwordHash: null,
  passwordChanged: false,
  lastLoginAt: null,
  status: "active",
};
const namespace: Namespace = {
  id: 4,
  publicId: "nsp0000000001",
  orgId: 1,
  name: "Team",
  description: "",
  status: "active",
  createdAt: new Date(0),
};

function service(
  overrides: Partial<TenancyRepository>,
  access?: SpaceAccessPort,
): TenancyService {
  return new TenancyService(overrides as unknown as TenancyRepository, access);
}

describe("TenancyService", () => {
  it("assembles whoami from the principal", async () => {
    const result = await service({
      getUser: async () => user,
      getOrganization: async () => org,
      listNamespaces: async () => [namespace],
    }).whoami({ kind: "api_key", orgId: 1, userId: 2, uinId: 5, employeeId: 6, apiKeyId: 9 });

    expect(result.user).toBe(user);
    expect(result.org).toBe(org);
    expect(result.namespaces).toEqual([namespace]);
    expect(result.roles).toEqual([]);
  });

  it("rejects whoami when the user is gone", async () => {
    await expect(
      service({
        getUser: async () => undefined,
        getOrganization: async () => org,
        listNamespaces: async () => [],
      }).whoami({ kind: "api_key", orgId: 1, userId: 2, uinId: 5, employeeId: 6, apiKeyId: 9 }),
    ).rejects.toMatchObject({ code: "unauthenticated", status: 401 });
  });

  it("creates a namespace from name and description", async () => {
    const createNamespace = vi.fn(
      async (input: { orgId: number; name: string; description?: string }): Promise<Namespace> => ({
        ...namespace,
        ...input,
        description: input.description ?? "",
      }),
    );
    const result = await service({ createNamespace }).createNamespace(
      { kind: "user", orgId: 1, userId: 2, uinId: 5, employeeId: 6, sysRole: "sys_admin" },
      { name: "Team", description: "Docs" },
    );

    expect(createNamespace).toHaveBeenCalledWith({
      orgId: 1,
      name: "Team",
      description: "Docs",
      createdBy: 2,
    });
    expect(result.name).toBe("Team");
  });

  it("maps duplicate namespace names to 409", async () => {
    const error = Object.assign(new Error("duplicate"), { code: "23505" });
    await expect(
      service({ createNamespace: async () => Promise.reject(error) }).createNamespace(
        { kind: "user", orgId: 1, userId: 2, uinId: 5, employeeId: 6, sysRole: "sys_admin" },
        { name: "Team" },
      ),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("renames the caller's organization for admins only", async () => {
    const renameOrganization = vi.fn(async () => ({ ...org, name: "Renamed" }));
    const admin = { kind: "user" as const, orgId: 1, userId: 2, uinId: 5, employeeId: 6, sysRole: "sys_admin" as const };

    await expect(service({ renameOrganization }).renameOrganization(admin, "Renamed")).resolves.toMatchObject({
      name: "Renamed",
    });
    expect(renameOrganization).toHaveBeenCalledWith(1, "Renamed");

    await expect(
      service({ renameOrganization }).renameOrganization(
        { ...admin, sysRole: "sys_employee" },
        "Renamed",
      ),
    ).rejects.toMatchObject({ code: "permission_denied", status: 403 });
  });
});

describe("TenancyService namespace access", () => {
  const member = { kind: "user" as const, orgId: 1, userId: 2, uinId: 5, employeeId: 6 };

  function access(overrides: Partial<SpaceAccessPort> = {}): SpaceAccessPort {
    return {
      visibleSpaceIds: async () => [namespace.id],
      writableSpaceIds: async () => [namespace.id],
      bindCreator: async () => undefined,
      read: async () => ({ scope: "custom", managerUserIds: [], viewerUserIds: [] }),
      write: async (input) => ({
        scope: input.scope,
        managerUserIds: input.managerUserIds,
        viewerUserIds: input.viewerUserIds,
      }),
      ...overrides,
    };
  }

  it("hides namespaces the caller cannot reach", async () => {
    const hidden = await service(
      { listNamespaces: async () => [namespace], findNamespaceByPublicId: async () => namespace },
      access({ visibleSpaceIds: async () => [] }),
    )
      .listNamespaces(member)
      .then((namespaces) => namespaces.length);
    expect(hidden).toBe(0);

    await expect(
      service({ findNamespaceByPublicId: async () => namespace }, access({ visibleSpaceIds: async () => [] }))
        .getNamespace(member, namespace.publicId),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("maps member public ids to user ids when writing acl", async () => {
    const write = vi.fn(access().write);
    const result = await service(
      {
        findNamespaceByPublicId: async () => namespace,
        findUserIdsByEmployeePublicIds: async () =>
          new Map([
            ["emp_owner", 2],
            ["emp_viewer", 7],
          ]),
        findEmployeePublicIdsByUserIds: async () =>
          new Map([
            [2, "emp_owner"],
            [7, "emp_viewer"],
          ]),
      },
      access({ write }),
    ).updateNamespaceAcl(member, namespace.publicId, {
      scope: "custom",
      managerIds: ["emp_owner"],
      viewerIds: ["emp_viewer"],
    });

    expect(write).toHaveBeenCalledWith({
      orgId: 1,
      namespaceId: namespace.id,
      actor: { kind: "user", userId: 2 },
      scope: "custom",
      managerUserIds: [2],
      viewerUserIds: [7],
    });
    expect(result).toEqual({
      public_scope: "custom",
      manager_ids: ["emp_owner"],
      scope_ids: ["emp_viewer"],
    });
  });

  it("rejects an unknown member id and a write the caller cannot perform", async () => {
    await expect(
      service(
        { findNamespaceByPublicId: async () => namespace, findUserIdsByEmployeePublicIds: async () => new Map() },
        access(),
      ).updateNamespaceAcl(member, namespace.publicId, {
        scope: "custom",
        managerIds: ["emp_missing"],
        viewerIds: [],
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      service(
        { findNamespaceByPublicId: async () => namespace },
        access({ writableSpaceIds: async () => [] }),
      ).updateNamespace(member, namespace.publicId, { name: "Hijack" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("binds the creator when a namespace is created", async () => {
    const bindCreator = vi.fn(async () => undefined);
    const createNamespace = vi.fn(async () => namespace);
    await service({ createNamespace }, access({ bindCreator })).createNamespace(
      { ...member, sysRole: "sys_employee" },
      { name: "Team" },
    );

    expect(bindCreator).toHaveBeenCalledWith({ orgId: 1, namespaceId: namespace.id, userId: 2 });
  });
});
