import { describe, expect, it, vi } from "vitest";
import type { TenancyRepository } from "../src/application/ports.js";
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

function service(overrides: Partial<TenancyRepository>): TenancyService {
  return new TenancyService(overrides as unknown as TenancyRepository);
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
