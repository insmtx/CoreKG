import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createServer, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { TenancyService } from "../src/application/tenancy-service.js";
import { apiKeyPrefix, hashToken } from "../src/domain/auth.js";
import { PostgresIdentityRepository } from "../src/infrastructure/postgres-identity.repository.js";
import { PostgresOrganizationRepository } from "../src/infrastructure/postgres-organization.repository.js";
import { PostgresTenancyRepository } from "../src/infrastructure/postgres-tenancy.repository.js";
import { registerTenancyRoutes } from "../src/interfaces/tenancy.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `space_crud_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

interface SpaceBody {
  id: string;
  name: string;
  description: string;
  data_source_type: string;
  data_source_subtype: string;
  status: string;
  created_at: string;
}

interface Tenant {
  orgId: number;
  token: string;
  workspaceId: string;
}

describe.skipIf(!url)("space crud routes", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let tenant: Tenant;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    tenant = await seedTenant(db, "tenant-a");

    app = createServer({
      service: "space-crud-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerTenancyRoutes(app, new TenancyService(new PostgresTenancyRepository(db)));
  });

  afterAll(async () => {
    await app?.close();
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  function call(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    requestUrl: string,
    payload?: Record<string, unknown>,
    token = tenant.token,
  ) {
    return app.inject({
      method,
      url: requestUrl,
      headers: { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  async function createSpace(name: string): Promise<{ id: string; body: SpaceBody }> {
    const response = await call("POST", "/v3/spaces", {
      workspace: tenant.workspaceId,
      name,
      description: "扫描件与报表",
      data_source_type: "db",
      data_source_subtype: "mysql",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as SpaceBody;
    return { id: body.id, body };
  }

  it("creates a space with metadata and reads it back", async () => {
    const { id, body } = await createSpace("Finance");

    expect(body).toMatchObject({
      id,
      name: "Finance",
      description: "扫描件与报表",
      data_source_type: "db",
      data_source_subtype: "mysql",
      status: "active",
    });
    expect(typeof body.created_at).toBe("string");

    const response = await call("GET", `/v3/spaces/${id}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id,
      name: "Finance",
      description: "扫描件与报表",
      data_source_type: "db",
      data_source_subtype: "mysql",
    });
  });

  it("renames and re-describes a space", async () => {
    const { id } = await createSpace("Ops");

    const response = await call("PATCH", `/v3/spaces/${id}`, {
      name: "Operations",
      description: "",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id, name: "Operations", description: "" });
  });

  it("archives a space and hides it from reads and lists", async () => {
    const { id } = await createSpace("Temp");

    expect((await call("DELETE", `/v3/spaces/${id}`)).statusCode).toBe(204);
    expect((await call("GET", `/v3/spaces/${id}`)).statusCode).toBe(404);

    const list = await call("GET", "/v3/spaces");
    expect(list.statusCode).toBe(200);
    const ids = (list.json().items as Array<{ id: string }>).map((item) => item.id);
    expect(ids).not.toContain(id);
  });

  it("hides another org's space behind one 404", async () => {
    const { id } = await createSpace("Private");
    const other = await seedTenant(db, "tenant-b");

    expect((await call("GET", `/v3/spaces/${id}`, undefined, other.token)).statusCode).toBe(404);
    expect(
      (await call("PATCH", `/v3/spaces/${id}`, { name: "Hijack" }, other.token)).statusCode,
    ).toBe(404);
    expect((await call("DELETE", `/v3/spaces/${id}`, undefined, other.token)).statusCode).toBe(404);
  });
});

async function seedTenant(db: Db, label: string): Promise<Tenant> {
  const identity = new PostgresIdentityRepository(db);
  const organizations = new PostgresOrganizationRepository(db);
  const tenancy = new PostgresTenancyRepository(db);

  const org = await organizations.createOrganization(label);
  const user = await identity.createUser({ email: `${label}@example.com` });
  const uin = await identity.createUin({
    userId: user.id,
    orgId: org.id,
    subjectType: "company",
    issuer: "corekg",
    name: label,
  });
  await organizations.createEmployee({
    orgId: org.id,
    userId: user.id,
    uinId: uin.id,
    sysRole: "sys_admin",
  });

  const token = `${label}-${randomBytes(8).toString("hex")}`;
  await sql`
    insert into api_keys (public_id, org_id, name, key_prefix, key_hash, created_by, uin_id)
    values (
      ${randomBytes(6).toString("hex")}, ${org.id}, ${label}, ${apiKeyPrefix(token)},
      ${hashToken(token)}, ${user.id}, ${uin.id}
    )
  `.execute(db);

  const workspace = await tenancy.createWorkspace(org.id, `${label} workspace`);
  return { orgId: org.id, token, workspaceId: workspace.publicId };
}
