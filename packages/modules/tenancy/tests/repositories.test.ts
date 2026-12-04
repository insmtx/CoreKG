import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import type { CreateLoginSettingInput } from "../src/application/ports/login-setting-repository.js";
import { hashToken } from "../src/domain/auth.js";
import { PostgresAuthRepository } from "../src/infrastructure/postgres-auth.repository.js";
import { PostgresIdentityRepository } from "../src/infrastructure/postgres-identity.repository.js";
import { PostgresLoginSettingRepository } from "../src/infrastructure/postgres-login-setting.repository.js";
import { PostgresOrganizationRepository } from "../src/infrastructure/postgres-organization.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `repo_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("postgres repositories", () => {
  let db: Db | undefined;
  let identity: PostgresIdentityRepository;
  let orgs: PostgresOrganizationRepository;
  let auth: PostgresAuthRepository;
  let settings: PostgresLoginSettingRepository;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    identity = new PostgresIdentityRepository(db);
    orgs = new PostgresOrganizationRepository(db);
    auth = new PostgresAuthRepository(db);
    settings = new PostgresLoginSettingRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("creates and finds a user, uin and employee within one org", async () => {
    const user = await identity.createUser({ email: "a@example.com", displayName: "A" });
    const org = await orgs.createOrganization("Acme");
    const uin = await identity.createUin({
      userId: user.id,
      orgId: org.id,
      subjectType: "company",
      issuer: "corekg",
      name: "A",
    });
    const employee = await orgs.createEmployee({
      orgId: org.id,
      userId: user.id,
      uinId: uin.id,
      sysRole: "sys_admin",
    });

    expect((await identity.findUserByEmail("A@Example.com"))?.id).toBe(user.id);
    expect((await identity.findUserByPublicId(user.publicId))?.id).toBe(user.id);
    expect((await identity.findUinByPublicId(uin.publicId))?.id).toBe(uin.id);
    expect((await identity.listUins(user.id)).map((row) => row.id)).toContain(uin.id);
    expect((await orgs.findEmployee(org.id, user.id))?.uinId).toBe(uin.id);
    expect(employee.orgId).toBe(org.id);
    expect((await orgs.listOrganizationsForUser(user.id)).map((row) => row.id)).toEqual([org.id]);
  });

  it("does not return another org's employee", async () => {
    const user = await identity.createUser({ email: "b@example.com" });
    const orgA = await orgs.createOrganization("A");
    const orgB = await orgs.createOrganization("B");
    const uin = await identity.createUin({
      userId: user.id,
      orgId: orgA.id,
      subjectType: "company",
      issuer: "corekg",
      name: "B",
    });
    await orgs.createEmployee({ orgId: orgA.id, userId: user.id, uinId: uin.id, sysRole: "sys_admin" });

    expect(await orgs.findEmployee(orgB.id, user.id)).toBeUndefined();
  });

  it("creates an individual uin without an org", async () => {
    const user = await identity.createUser({ email: "individual@example.com" });
    const uin = await identity.createUin({
      userId: user.id,
      orgId: null,
      subjectType: "individual",
      issuer: "corekg",
      name: "Individual",
    });

    expect(uin.orgId).toBeNull();
    expect(uin.subjectType).toBe("individual");
  });

  it("consumes a refresh token once", async () => {
    const user = await identity.createUser({ email: "refresh@example.com" });
    const expiresAt = new Date(Date.now() + 60_000);

    await auth.upsertRefreshToken(user.id, hashToken("t"), expiresAt);
    expect(await auth.consumeRefreshToken(user.id, hashToken("t"))).toBe(true);
    expect(await auth.consumeRefreshToken(user.id, hashToken("t"))).toBe(false);
  });

  it("consumes a verification code once and rejects an expired one", async () => {
    const input = {
      scene: "login",
      channel: "email" as const,
      identifier: "code@example.com",
      codeHash: hashToken("123456"),
    };
    await auth.insertVerificationCode({ ...input, expiresAt: new Date(Date.now() + 60_000) });

    expect(await auth.consumeVerificationCode(input)).toBe(true);
    expect(await auth.consumeVerificationCode(input)).toBe(false);

    const expired = {
      scene: "login",
      channel: "email" as const,
      identifier: "expired@example.com",
      codeHash: hashToken("654321"),
      expiresAt: new Date(Date.now() - 1_000),
    };
    await auth.insertVerificationCode(expired);
    expect(await auth.consumeVerificationCode(expired)).toBe(false);
  });

  it("counts attempts inside a window and resets once it lapses", async () => {
    expect(await auth.incrementAttempt("login:1", 60)).toBe(1);
    expect(await auth.incrementAttempt("login:1", 60)).toBe(2);
    expect(await auth.incrementAttempt("login:2", 0)).toBe(1);
    expect(await auth.incrementAttempt("login:2", 0)).toBe(1);
    await auth.resetAttempt("login:1");
    expect(await auth.incrementAttempt("login:1", 60)).toBe(1);
  });

  it("resolves a principal from an api key and disables it by org", async () => {
    const user = await identity.createUser({ email: "key@example.com" });
    const org = await orgs.createOrganization("Keys");
    const uin = await identity.createUin({
      userId: user.id,
      orgId: org.id,
      subjectType: "company",
      issuer: "corekg",
      name: "Key",
    });
    const employee = await orgs.createEmployee({
      orgId: org.id,
      userId: user.id,
      uinId: uin.id,
      sysRole: "sys_admin",
    });
    const created = await auth.createApiKey({
      orgId: org.id,
      userId: user.id,
      uinId: uin.id,
      name: "ci",
      plaintext: "yg-0123456789abcdef0123456789abcdef",
    });
    expect(created.keyHash).toBe(hashToken("yg-0123456789abcdef0123456789abcdef"));

    const principal = await auth.findPrincipalByKeyHash(
      hashToken("yg-0123456789abcdef0123456789abcdef"),
    );
    expect(principal).toMatchObject({
      kind: "api_key",
      orgId: org.id,
      userId: user.id,
      uinId: uin.id,
      employeeId: employee.id,
      sysRole: "sys_admin",
      orgPublicId: org.publicId,
      userPublicId: user.publicId,
    });

    const keys = await auth.listApiKeys(org.id);
    expect(keys).toHaveLength(1);
    expect(keys[0]?.keyPrefix).toBe("yg-01234");
    expect(await auth.disableApiKey(org.id, keys[0]?.publicId as string)).toBe(true);
    expect(
      await auth.findPrincipalByKeyHash(hashToken("yg-0123456789abcdef0123456789abcdef")),
    ).toBeUndefined();
  });

  it("resolves login settings by the longest path prefix", async () => {
    await settings.createLoginSetting(setting({ domainName: "app.example.com", path: null }));
    await settings.createLoginSetting(setting({ domainName: "app.example.com", path: "/api" }));
    await settings.createLoginSetting(setting({ domainName: "app.example.com", path: "/api/admin" }));

    expect((await settings.findLoginSetting("app.example.com", "/api/users"))?.path).toBe("/api");
    expect((await settings.findLoginSetting("app.example.com", "/api/admin/x"))?.path).toBe(
      "/api/admin",
    );
    expect((await settings.findLoginSetting("app.example.com", "/other"))?.path).toBeNull();
    expect(await settings.findLoginSetting("other.example.com", "/api")).toBeUndefined();
  });

  it("upserts jwt and integration settings", async () => {
    const jwt = await settings.upsertJwtSetting({
      id: 0,
      issuer: "corekg",
      secret: "s1",
      expireSeconds: 900,
      audience: "user",
      status: "active",
    });
    expect(jwt.expireSeconds).toBe(900);
    const rotated = await settings.upsertJwtSetting({ ...jwt, secret: "s2", expireSeconds: 60 });
    expect(rotated.secret).toBe("s2");
    expect((await settings.findJwtSetting("corekg"))?.secret).toBe("s2");

    await settings.upsertIntegrationSetting("smtp", { addr: "smtp:25" });
    expect((await settings.findIntegrationSetting("smtp"))?.config).toEqual({ addr: "smtp:25" });
  });
});

function setting(overrides: Partial<CreateLoginSettingInput>): CreateLoginSettingInput {
  return {
    domainName: "localhost",
    path: null,
    env: null,
    isEnableWechat: false,
    isEnableWechatcom: false,
    isEnablePhone: false,
    isEnableEmail: false,
    isEnablePassword: true,
    title: null,
    imageUrl: null,
    appId: null,
    appIdCom: null,
    agentId: null,
    allowRegister: false,
    issuer: "corekg",
    authKey: null,
    loginUrl: null,
    githubClientId: null,
    config: {},
    ...overrides,
  };
}

describe.skipIf(!url)("postgres member and department queries", () => {
  let db: Db | undefined;
  let identity: PostgresIdentityRepository;
  let orgs: PostgresOrganizationRepository;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    identity = new PostgresIdentityRepository(db);
    orgs = new PostgresOrganizationRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("filters members by department and archives without losing links unless forced", async () => {
    const user = await identity.createUser({ email: "member@example.com" });
    const org = await orgs.createOrganization("Members");
    const uin = await identity.createUin({
      userId: user.id,
      orgId: org.id,
      subjectType: "company",
      issuer: "corekg",
      name: "Member",
    });
    const employee = await orgs.createEmployee({
      orgId: org.id,
      userId: user.id,
      uinId: uin.id,
      sysRole: "sys_admin",
    });
    const root = await orgs.createDepartment({ orgId: org.id, parentId: null, name: "Root" });
    const child = await orgs.createDepartment({
      orgId: org.id,
      parentId: root.id,
      name: "Child",
    });
    await orgs.setEmployeeDepartments(employee.id, [child.id]);

    expect((await orgs.findEmployeeByPublicId(org.id, employee.publicId))?.id).toBe(employee.id);
    expect((await orgs.findDepartmentByPublicId(org.id, child.publicId))?.id).toBe(child.id);
    expect(await orgs.departmentNameTaken(org.id, root.id, "Child")).toBe(true);
    expect(await orgs.departmentNameTaken(org.id, root.id, "Child", child.id)).toBe(false);
    expect(await orgs.departmentNameTaken(org.id, null, "Root")).toBe(true);
    expect(await orgs.countDepartmentMembers(child.id)).toBe(1);

    const page = await orgs.listMembers(org.id, {
      status: "active",
      departmentId: child.id,
      limit: 10,
    });
    expect(page.map((row) => row.id)).toEqual([employee.id]);
    expect(await orgs.listMembers(org.id, { cursorId: employee.id, limit: 10 })).toEqual([]);

    await orgs.archiveDepartment(child.id, false);
    expect(await orgs.listDepartments(org.id)).toHaveLength(1);
    expect(await orgs.countDepartmentMembers(child.id)).toBe(1);

    await orgs.archiveDepartment(child.id, true);
    expect(await orgs.countDepartmentMembers(child.id)).toBe(0);
  });
});
