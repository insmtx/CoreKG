import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import {
  createDb,
  createLogger,
  destroyDb,
  runMigrations,
  type Db,
  type ServerConfig,
} from "@corekg/framework";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthService } from "../src/application/auth-service.js";
import { BootstrapService } from "../src/application/bootstrap-service.js";
import { scryptPasswordHasher } from "../src/infrastructure/password-hasher.js";
import { PostgresLoginSettingRepository } from "../src/infrastructure/postgres-login-setting.repository.js";
import { PostgresOrganizationRepository } from "../src/infrastructure/postgres-organization.repository.js";
import { PostgresTransactionManager } from "../src/infrastructure/postgres-transaction.js";
import { seedFromEnv } from "../src/infrastructure/seed.js";
import { createFakes, type Fakes } from "./fakes.js";

const logger = createLogger({ service: "bootstrap-test", level: "silent" });

function serverConfig(
  bootstrap: {
    orgName?: string;
    adminEmail?: string;
    adminPassword?: string | undefined;
    adminName?: string;
  } = {},
): ServerConfig {
  const merged = {
    orgName: "Acme",
    adminEmail: "a@example.com",
    adminPassword: "longenough",
    ...bootstrap,
  };
  return {
    service: "test",
    host: "127.0.0.1",
    port: 1,
    env: "test",
    logLevel: "silent",
    ...(merged.adminPassword === undefined
      ? {}
      : {
          bootstrap: {
            orgName: merged.orgName,
            adminEmail: merged.adminEmail,
            adminPassword: merged.adminPassword,
          },
        }),
  };
}

function serviceFor(fakes: Fakes): BootstrapService {
  return new BootstrapService({
    organizations: fakes.organizations,
    loginSettings: fakes.loginSettings,
    passwords: fakes.deps.passwords,
    transactions: fakes.deps.transactions,
  });
}

describe("BootstrapService", () => {
  it("seeds once and skips when an organization already exists", async () => {
    const fakes = createFakes();
    const service = serviceFor(fakes);
    const config = serverConfig();

    await seedFromEnv(config, service, logger);
    await seedFromEnv(config, service, logger);

    expect(fakes.countOrganizations()).toBe(1);
    expect(await fakes.loginSettings.listLoginSettings()).toHaveLength(1);
    expect(await fakes.loginSettings.listJwtSettings()).toHaveLength(1);
  });

  it("requires an admin password", async () => {
    const fakes = createFakes();
    await seedFromEnv(serverConfig({ adminPassword: undefined }), serviceFor(fakes), logger);
    expect(fakes.countOrganizations()).toBe(0);
  });

  it("returns 409 on a second web initialize", async () => {
    const fakes = createFakes();
    const service = serviceFor(fakes);
    const input = {
      orgName: "Acme",
      adminEmail: "a@example.com",
      adminPassword: "longenough",
    };

    await service.initialize(input);

    await expect(service.initialize(input)).rejects.toMatchObject({
      code: "conflict",
      status: 409,
    });
    expect(fakes.countOrganizations()).toBe(1);
    expect((await service.status()).initialized).toBe(true);
  });

  it("creates a sys_admin who can log in with the seeded password", async () => {
    const fakes = createFakes();
    await seedFromEnv(serverConfig({ adminName: "Admin" }), serviceFor(fakes), logger);

    expect(fakes.created.employee?.sysRole).toBe("sys_admin");
    expect(fakes.created.workspace?.name).toBe("default");
    // V2 parity: a root department named after the org holds the admin.
    const departments = await fakes.organizations.listDepartments(fakes.created.org!.id);
    expect(departments).toHaveLength(1);
    expect(departments[0]).toMatchObject({ name: "Acme", parentId: null, sort: 1000 });
    expect(await fakes.organizations.listEmployeeDepartments(fakes.created.org!.id)).toContainEqual({
      employeeId: fakes.created.employee!.id,
      departmentId: departments[0]!.id,
    });
    const jwt = await fakes.loginSettings.findJwtSetting("corekg");
    expect(jwt?.secret).toHaveLength(64);

    const login = await new AuthService(fakes.deps).loginWithPassword({
      username: "a@example.com",
      password: "longenough",
    });
    expect(login.status).toBe("success");
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `bootstrap_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("BootstrapService on postgres", () => {
  let db: Db | undefined;
  let service: BootstrapService;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    service = new BootstrapService({
      organizations: new PostgresOrganizationRepository(db),
      loginSettings: new PostgresLoginSettingRepository(db),
      passwords: scryptPasswordHasher,
      transactions: new PostgresTransactionManager(db),
    });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  it("serializes two concurrent first-run initializes", async () => {
    const input = {
      orgName: "Acme",
      adminEmail: "a@example.com",
      adminPassword: "longenough",
    };

    const results = await Promise.allSettled([service.initialize(input), service.initialize(input)]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({ status: "rejected", reason: { code: "conflict" } });

    const admin = createDb(url as string);
    const count = await sql<{ count: string }>`
      select count(*) as count from ${sql.id(schema)}.organizations
    `.execute(admin);
    await destroyDb(admin);
    expect(Number(count.rows[0]?.count)).toBe(1);
  });
});
