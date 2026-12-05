import { describe, expect, it, vi } from "vitest";
import type { TenancyRepository } from "../src/application/ports.js";
import type { SpaceAccessPort } from "../src/application/space-access.js";
import { TenancyService } from "../src/application/tenancy-service.js";
import type { Organization, Space, User, Workspace } from "../src/domain/tenancy.js";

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
const workspace: Workspace = {
  id: 3,
  publicId: "ws0000000001",
  orgId: 1,
  name: "default",
  status: "active",
};
const space: Space = {
  id: 4,
  publicId: "sp0000000001",
  orgId: 1,
  workspaceId: 3,
  name: "Team",
  description: "",
  dataSourceType: "standard",
  dataSourceSubtype: "standard",
  type: "team",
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
      listSpaces: async () => [space],
    }).whoami({ kind: "api_key", orgId: 1, userId: 2, uinId: 5, employeeId: 6, apiKeyId: 9 });

    expect(result.user).toBe(user);
    expect(result.org).toBe(org);
    expect(result.spaces).toEqual([space]);
    expect(result.roles).toEqual([]);
  });

  it("rejects whoami when the user is gone", async () => {
    await expect(
      service({
        getUser: async () => undefined,
        getOrganization: async () => org,
        listSpaces: async () => [],
      }).whoami({ kind: "api_key", orgId: 1, userId: 2, uinId: 5, employeeId: 6, apiKeyId: 9 }),
    ).rejects.toMatchObject({ code: "unauthenticated", status: 401 });
  });

  it("resolves a space's workspace inside the caller's org", async () => {
    const createSpace = vi.fn(
      async (input: {
        orgId: number;
        workspaceId: number;
        name: string;
        type: "team" | "personal" | "company";
      }): Promise<Space> => ({ ...space, ...input }),
    );
    const result = await service({
      findWorkspaceByPublicId: vi.fn(async () => workspace),
      createSpace,
    }).createSpace(1, { workspacePublicId: workspace.publicId, name: "Team", type: "team" });

    expect(createSpace).toHaveBeenCalledWith({
      orgId: 1,
      workspaceId: 3,
      name: "Team",
      type: "team",
    });
    expect(result.workspaceId).toBe(3);
  });

  it("rejects a space in an unknown workspace", async () => {
    await expect(
      service({ findWorkspaceByPublicId: async () => undefined }).createSpace(1, {
        workspacePublicId: "missing00000",
        name: "Team",
        type: "team",
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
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

describe("TenancyService space access", () => {
  const member = { kind: "user" as const, orgId: 1, userId: 2, uinId: 5, employeeId: 6 };

  function access(overrides: Partial<SpaceAccessPort> = {}): SpaceAccessPort {
    return {
      visibleSpaceIds: async () => [space.id],
      writableSpaceIds: async () => [space.id],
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

  it("hides spaces the caller cannot reach", async () => {
    const hidden = await service(
      { listSpaces: async () => [space], findSpaceByPublicId: async () => space },
      access({ visibleSpaceIds: async () => [] }),
    )
      .listSpaces(member, undefined)
      .then((spaces) => spaces.length);
    expect(hidden).toBe(0);

    await expect(
      service({ findSpaceByPublicId: async () => space }, access({ visibleSpaceIds: async () => [] }))
        .getSpace(member, space.publicId),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("maps member public ids to user ids when writing acl", async () => {
    const write = vi.fn(access().write);
    const result = await service(
      {
        findSpaceByPublicId: async () => space,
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
    ).updateSpaceAcl(member, space.publicId, {
      scope: "custom",
      managerIds: ["emp_owner"],
      viewerIds: ["emp_viewer"],
    });

    expect(write).toHaveBeenCalledWith({
      orgId: 1,
      spaceId: space.id,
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
        { findSpaceByPublicId: async () => space, findUserIdsByEmployeePublicIds: async () => new Map() },
        access(),
      ).updateSpaceAcl(member, space.publicId, {
        scope: "custom",
        managerIds: ["emp_missing"],
        viewerIds: [],
      }),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      service(
        { findSpaceByPublicId: async () => space },
        access({ writableSpaceIds: async () => [] }),
      ).updateSpace(member, space.publicId, { name: "Hijack" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("binds the creator when a space is created", async () => {
    const bindCreator = vi.fn(async () => undefined);
    const createSpace = vi.fn(async () => space);
    await service(
      { findWorkspaceByPublicId: async () => workspace, createSpace },
      access({ bindCreator }),
    ).createSpace(1, { workspacePublicId: workspace.publicId, name: "Team", type: "team" }, 2);

    expect(bindCreator).toHaveBeenCalledWith({ orgId: 1, spaceId: space.id, userId: 2 });
  });
});
