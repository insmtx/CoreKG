import { describe, expect, it } from "vitest";
import { DepartmentService } from "../src/application/department-service.js";
import { MemberService } from "../src/application/member-service.js";
import type { Principal } from "../src/domain/auth.js";
import { createFakes, type Fakes } from "./fakes.js";

interface Seeded {
  principal: Principal;
  employeePublicId: string;
}

async function seedAdmin(fakes: Fakes, email = "admin@example.com"): Promise<Seeded> {
  const user = await fakes.identity.createUser({
    email,
    passwordHash: await fakes.deps.passwords.hash("adminpass"),
  });
  const org = await fakes.organizations.createOrganization("Acme");
  const uin = await fakes.identity.createUin({
    userId: user.id,
    orgId: org.id,
    subjectType: "company",
    issuer: "corekg",
    name: "Admin",
  });
  const employee = await fakes.organizations.createEmployee({
    orgId: org.id,
    userId: user.id,
    uinId: uin.id,
    sysRole: "sys_admin",
  });
  return {
    principal: {
      kind: "user",
      userId: user.id,
      orgId: org.id,
      uinId: uin.id,
      employeeId: employee.id,
      sysRole: "sys_admin",
    },
    employeePublicId: employee.publicId,
  };
}

function services(fakes: Fakes) {
  return {
    members: new MemberService({
      identity: fakes.identity,
      organizations: fakes.organizations,
      passwords: fakes.deps.passwords,
      transactions: fakes.deps.transactions,
    }),
    departments: new DepartmentService({
      organizations: fakes.organizations,
      transactions: fakes.deps.transactions,
    }),
  };
}

describe("MemberService", () => {
  it("creates a member with an explicit password and no default", async () => {
    const fakes = createFakes();
    const { principal } = await seedAdmin(fakes);
    const member = await services(fakes).members.create(principal, {
      email: "M@Example.com",
      name: "M",
      password: "longenough",
    });

    expect(member.email).toBe("m@example.com");
    expect(member.sysRole).toBe("sys_employee");
    expect(fakes.created.user?.passwordHash).toMatch(/^scrypt\$/);
    expect(fakes.created.user?.passwordHash).not.toContain("longenough");

    const user = fakes.created.user;
    const uins = await fakes.identity.listUins(user?.id as number);
    expect(uins.map((uin) => uin.subjectType)).toEqual(["company"]);
  });

  it("rejects a member from another org with 404", async () => {
    const fakes = createFakes();
    const first = await seedAdmin(fakes);
    const other = await seedAdmin(fakes, "other@example.com");

    await expect(
      services(fakes).members.get(first.principal, other.employeePublicId),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("refuses duplicate membership and non-admin writes", async () => {
    const fakes = createFakes();
    const { principal } = await seedAdmin(fakes);
    const member = await services(fakes).members.create(principal, {
      email: "m@example.com",
      name: "M",
      password: "longenough",
    });

    await expect(
      services(fakes).members.create(principal, {
        email: "m@example.com",
        name: "M again",
        password: "longenough",
      }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });

    const employeePrincipal: Principal = { ...principal, sysRole: "sys_employee" };
    await expect(
      services(fakes).members.update(employeePrincipal, member.id, { name: "Nope" }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("refuses to reset the shared password or phone of a multi-org user", async () => {
    const fakes = createFakes();
    const first = await seedAdmin(fakes);
    const second = await seedAdmin(fakes, "other@example.com");
    const linked = await services(fakes).members.create(first.principal, {
      email: "other@example.com",
      name: "Other",
      password: "longenough",
    });

    await expect(
      services(fakes).members.resetPassword(first.principal, linked.id, "hijackedpass"),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
    await expect(
      services(fakes).members.update(first.principal, linked.id, { phone: "13800000000" }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
    expect((await fakes.identity.findUserById(second.principal.userId))?.passwordHash).toBeDefined();
  });

  it("rejects an email and phone that belong to different users", async () => {
    const fakes = createFakes();
    const { principal } = await seedAdmin(fakes);
    await fakes.identity.createUser({ email: "email@example.com" });
    await fakes.identity.createUser({ phone: "13900000000" });

    await expect(
      services(fakes).members.create(principal, {
        email: "email@example.com",
        phone: "13900000000",
        name: "Mixed",
        password: "longenough",
      }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("lists members inside one department with a cursor", async () => {
    const fakes = createFakes();
    const { principal } = await seedAdmin(fakes);
    const { members, departments } = services(fakes);
    const department = await departments.create(principal, { name: "R&D" });
    for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
      await members.create(principal, {
        email,
        name: email,
        password: "longenough",
        departmentIds: [department.id],
      });
    }

    const firstPage = await members.list(principal, { department: department.id, limit: 2 });
    expect(firstPage.items).toHaveLength(2);
    expect(firstPage.nextCursor).not.toBeNull();

    const secondPage = await members.list(principal, {
      department: department.id,
      limit: 2,
      cursor: firstPage.nextCursor as string,
    });
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();
    expect(secondPage.items[0]?.departmentIds).toEqual([department.id]);
  });
});

describe("DepartmentService", () => {
  it("builds a department tree and archives only empty departments", async () => {
    const fakes = createFakes();
    const { principal } = await seedAdmin(fakes);
    const { members, departments } = services(fakes);
    const parent = await departments.create(principal, { name: "Root" });
    const child = await departments.create(principal, {
      name: "Child",
      parentId: parent.id,
    });

    const tree = await departments.tree(principal);
    expect(tree[0]?.name).toBe("Root");
    expect(tree[0]?.children[0]?.name).toBe("Child");

    await members.create(principal, {
      email: "m@example.com",
      name: "M",
      password: "longenough",
      departmentIds: [child.id],
    });
    await expect(departments.archive(principal, child.id, false)).rejects.toMatchObject({
      code: "invalid_argument",
      status: 400,
    });

    await departments.archive(principal, child.id, true);
    expect((await departments.list(principal)).map((row) => row.name)).toEqual(["Root"]);
    expect(await fakes.organizations.listEmployeeDepartments(principal.orgId)).toEqual([]);
  });

  it("rejects duplicate names and cycles", async () => {
    const fakes = createFakes();
    const { principal } = await seedAdmin(fakes);
    const { departments } = services(fakes);
    const root = await departments.create(principal, { name: "Root" });
    const child = await departments.create(principal, { name: "Child", parentId: root.id });

    await expect(departments.create(principal, { name: "Root" })).rejects.toMatchObject({
      code: "conflict",
      status: 409,
    });
    await expect(
      departments.update(principal, root.id, { parentId: child.id }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });

  it("never exposes an archived department to a member write", async () => {
    const fakes = createFakes();
    const { principal } = await seedAdmin(fakes);
    const { members, departments } = services(fakes);
    const department = await departments.create(principal, { name: "Old" });
    await departments.archive(principal, department.id, false);

    await expect(
      members.create(principal, {
        email: "m@example.com",
        name: "M",
        password: "longenough",
        departmentIds: [department.id],
      }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});
