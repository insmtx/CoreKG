import { sql } from "kysely";
import { expect, it } from "vitest";
import { createId } from "@corekg/framework";
import { PermissionService } from "../src/application/permission-service.js";
import { createChunkAclResolver } from "../src/infrastructure/postgres-chunk-acl-resolver.js";
import { PostgresPermissionRepository } from "../src/infrastructure/postgres-permission.repository.js";
import { describeDb, useTestDb } from "./support/db.js";

describeDb("unauthorized access regression", () => {
  const db = useTestDb();

  async function createOrg(name: string): Promise<number> {
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, ${name}) returning id
    `.execute(db());
    return Number(org.rows[0]!.id);
  }

  async function createNamespace(
    orgId: number,
    name: string,
    scope: "custom" | "company" = "custom",
  ): Promise<number> {
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name, public_scope)
      values (${createId()}, ${orgId}, ${name}, ${scope}) returning id
    `.execute(db());
    return Number(namespace.rows[0]!.id);
  }

  async function createUser(): Promise<number> {
    const user = await sql<{ id: string }>`
      insert into users (public_id, email)
      values (${createId()}, ${`${createId()}@example.com`}) returning id
    `.execute(db());
    return Number(user.rows[0]!.id);
  }

  async function createDepartment(
    orgId: number,
    name: string,
    parentId?: number,
  ): Promise<number> {
    const department = await sql<{ id: string }>`
      insert into departments (public_id, org_id, parent_id, name)
      values (${createId()}, ${orgId}, ${parentId ?? null}, ${name}) returning id
    `.execute(db());
    return Number(department.rows[0]!.id);
  }

  async function createEmployee(
    orgId: number,
    userId: number,
    departmentId: number,
  ): Promise<void> {
    const uin = await sql<{ id: string }>`
      insert into user_identifications (public_id, user_id, org_id, subject_type, issuer, name)
      values (${createId()}, ${userId}, ${orgId}, 'company', 'corekg', 'member') returning id
    `.execute(db());
    const employee = await sql<{ id: string }>`
      insert into employees (public_id, org_id, user_id, uin_id)
      values (${createId()}, ${orgId}, ${userId}, ${Number(uin.rows[0]!.id)}) returning id
    `.execute(db());
    await sql`
      insert into employee_departments (employee_id, department_id, is_primary)
      values (${Number(employee.rows[0]!.id)}, ${departmentId}, true)
    `.execute(db());
  }

  async function bindRole(
    orgId: number,
    namespaceId: number,
    subjectType: string,
    subjectId: number,
    roleName: string,
  ): Promise<void> {
    const role = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = ${roleName}
    `.execute(db());
    await sql`
      insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
      values (${createId()}, ${orgId}, ${namespaceId}, ${subjectType}, ${subjectId}, ${Number(role.rows[0]!.id)})
    `.execute(db());
  }

  async function addAcl(input: {
    orgId: number;
    namespaceId: number;
    resourceId: number;
    subjectType: string;
    subjectId: number;
    effect: "allow" | "deny";
  }): Promise<void> {
    await sql`
      insert into resource_acl
        (public_id, org_id, namespace_id, resource_type, resource_id, subject_type, subject_id, action, effect)
      values
        (${createId()}, ${input.orgId}, ${input.namespaceId}, 'document', ${input.resourceId},
         ${input.subjectType}, ${input.subjectId}, 'read', ${input.effect})
    `.execute(db());
  }

  async function fixture() {
    const orgId = await createOrg("Acme");
    const otherOrgId = await createOrg("Other");
    const spaceId = await createNamespace(orgId, "Team");
    const companySpaceId = await createNamespace(orgId, "Company", "company");
    const otherSpaceId = await createNamespace(otherOrgId, "Other");
    const permission = new PermissionService(new PostgresPermissionRepository(db()));
    await permission.seed();
    const parentDept = await createDepartment(orgId, "Engineering");
    const childDept = await createDepartment(orgId, "Platform", parentDept);
    const siblingDept = await createDepartment(orgId, "Sales");
    const childUser = await createUser();
    const siblingUser = await createUser();
    const outsider = await createUser();
    await createEmployee(orgId, childUser, childDept);
    await createEmployee(orgId, siblingUser, siblingDept);
    await bindRole(orgId, spaceId, "user", childUser, "viewer");
    await bindRole(orgId, spaceId, "user", siblingUser, "viewer");
    return {
      orgId,
      otherOrgId,
      spaceId,
      companySpaceId,
      otherSpaceId,
      permission,
      parentDept,
      childDept,
      siblingDept,
      childUser,
      siblingUser,
      outsider,
    };
  }

  it("inherits department allow/deny and company rules with explicit deny first", async () => {
    const f = await fixture();
    const subject = (userId: number) => ({
      type: "user" as const,
      id: userId,
      orgId: f.orgId,
      namespaceIds: [f.spaceId],
    });

    // 1. Department allow reaches the child department and wins over the role.
    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 101,
      subjectType: "department",
      subjectId: f.parentDept,
      effect: "allow",
    });
    expect(
      await f.permission.check({
        subject: subject(f.childUser),
        resource: { type: "document", id: 101, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: true, reason: "explicit_allow" });

    // 2. Department deny reaches the child department and beats the viewer role.
    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 102,
      subjectType: "department",
      subjectId: f.parentDept,
      effect: "deny",
    });
    expect(
      await f.permission.check({
        subject: subject(f.childUser),
        resource: { type: "document", id: 102, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: false, reason: "explicit_deny" });
    expect(
      await f.permission.check({
        subject: subject(f.siblingUser),
        resource: { type: "document", id: 102, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: true, reason: "role_allow" });

    // A sibling department neither inherits the allow nor the deny.
    expect(
      await f.permission.check({
        subject: subject(f.siblingUser),
        resource: { type: "document", id: 101, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: true, reason: "role_allow" });

    // 3. Company allow/deny reaches every member of the org.
    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 103,
      subjectType: "company",
      subjectId: f.orgId,
      effect: "allow",
    });
    expect(
      await f.permission.check({
        subject: subject(f.outsider),
        resource: { type: "document", id: 103, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: true, reason: "explicit_allow" });

    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 104,
      subjectType: "company",
      subjectId: f.orgId,
      effect: "deny",
    });
    expect(
      await f.permission.check({
        subject: subject(f.siblingUser),
        resource: { type: "document", id: 104, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: false, reason: "explicit_deny" });

    // The sibling user is not a department member, so the denials do not apply.
    expect(
      await f.permission.deniedResourceIds({
        subject: { type: "user", id: f.siblingUser, orgId: f.orgId, namespaceIds: [f.spaceId] },
        namespaceIds: [f.spaceId],
        action: "read",
        resourceType: "document",
      }),
    ).toEqual([104]);
    expect(
      await f.permission.deniedResourceIds({
        subject: { type: "user", id: f.childUser, orgId: f.orgId, namespaceIds: [f.spaceId] },
        namespaceIds: [f.spaceId],
        action: "read",
        resourceType: "document",
      }),
    ).toEqual([102, 104]);
  });

  it("expands department role bindings into reachable and readable spaces", async () => {
    const f = await fixture();
    const deptSpaceId = await createNamespace(f.orgId, "Dept only");
    await bindRole(f.orgId, deptSpaceId, "department", f.parentDept, "viewer");

    const childReachable = await f.permission.readableNamespaceIds({
      orgId: f.orgId,
      subjectType: "user",
      subjectId: f.childUser,
      action: "read",
    });
    expect(childReachable).toEqual(expect.arrayContaining([f.spaceId, f.companySpaceId, deptSpaceId]));

    const siblingReachable = await f.permission.readableNamespaceIds({
      orgId: f.orgId,
      subjectType: "user",
      subjectId: f.siblingUser,
      action: "read",
    });
    expect(siblingReachable).toEqual(expect.arrayContaining([f.spaceId, f.companySpaceId]));
    expect(siblingReachable).not.toContain(deptSpaceId);

    const foreignReachable = await f.permission.reachableNamespaceIds({
      orgId: f.orgId,
      subjectType: "user",
      subjectId: f.siblingUser,
      action: "read",
    });
    expect(foreignReachable).not.toContain(f.otherSpaceId);
  });

  it("keeps API keys scoped and inherits the creator's department chain", async () => {
    const f = await fixture();
    const key = await sql<{ id: string }>`
      insert into api_keys (public_id, org_id, name, key_prefix, key_hash, created_by)
      values (${createId()}, ${f.orgId}, 'scoped', 'ke_v3_reg', ${createId()}, ${f.childUser})
      returning id
    `.execute(db());
    const keyId = Number(key.rows[0]!.id);
    const subject = {
      type: "api_key" as const,
      id: keyId,
      orgId: f.orgId,
      namespaceIds: [f.spaceId],
    };
    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 201,
      subjectType: "department",
      subjectId: f.parentDept,
      effect: "allow",
    });

    expect(
      await f.permission.check({
        subject,
        resource: { type: "document", id: 201, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: false, reason: "api_key_scope" });

    await sql`
      insert into api_key_scopes (key_id, namespace_id, action)
      values (${keyId}, ${f.spaceId}, 'read')
    `.execute(db());
    expect(
      await f.permission.check({
        subject,
        resource: { type: "document", id: 201, namespaceId: f.spaceId },
        action: "read",
      }),
    ).toMatchObject({ allowed: true, reason: "explicit_allow" });
    expect(
      await f.permission.subjectScope({
        orgId: f.orgId,
        subjectType: "api_key",
        subjectId: keyId,
      }),
    ).toEqual({ departmentIds: [f.parentDept, f.childDept], companyId: f.orgId });
  });

  it("computes chunk ACL columns for department, company, deny and default chunks", async () => {
    const f = await fixture();
    const resolver = createChunkAclResolver(db());
    const resolve = (documentId: number) =>
      resolver.resolve({ orgId: f.orgId, namespaceId: f.spaceId, documentId });

    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 301,
      subjectType: "department",
      subjectId: f.parentDept,
      effect: "allow",
    });
    expect(await resolve(301)).toEqual({
      visibility: "space",
      aclRead: [],
      aclDeptRead: [f.parentDept],
      aclOrg: false,
      aclTruncated: false,
    });

    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 302,
      subjectType: "company",
      subjectId: f.orgId,
      effect: "allow",
    });
    expect(await resolve(302)).toMatchObject({ aclOrg: true, aclTruncated: false });

    await addAcl({
      orgId: f.orgId,
      namespaceId: f.spaceId,
      resourceId: 303,
      subjectType: "user",
      subjectId: f.siblingUser,
      effect: "deny",
    });
    expect(await resolve(303)).toMatchObject({ aclTruncated: true });

    expect(
      await resolver.resolve({
        orgId: f.orgId,
        namespaceId: f.companySpaceId,
        documentId: 304,
      }),
    ).toMatchObject({ aclOrg: true, visibility: "space" });

    expect(await resolve(305)).toEqual({
      visibility: "space",
      aclRead: [],
      aclDeptRead: [],
      aclOrg: false,
      aclTruncated: false,
    });
  });
});
