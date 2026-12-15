import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createServer, destroyDb, runMigrations, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { SpaceAccessActor, SpaceAccessPort } from "../src/application/space-access.js";
import { TenancyService } from "../src/application/tenancy-service.js";
import { apiKeyPrefix, hashToken } from "../src/domain/auth.js";
import { PostgresIdentityRepository } from "../src/infrastructure/postgres-identity.repository.js";
import { PostgresOrganizationRepository } from "../src/infrastructure/postgres-organization.repository.js";
import { PostgresTenancyRepository } from "../src/infrastructure/postgres-tenancy.repository.js";
import { registerTenancyRoutes } from "../src/interfaces/tenancy.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `namespace_crud_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

interface NamespaceBody {
  id: string;
  name: string;
  description: string;
  status: string;
  created_at: string;
  is_admin: boolean;
}

interface Tenant {
  orgId: number;
  userId: number;
  employeePublicId: string;
  token: string;
}

class MemorySpaceAccess implements SpaceAccessPort {
  private readonly managers = new Map<Id, Set<Id>>();
  private readonly viewers = new Map<Id, Set<Id>>();

  async visibleSpaceIds(input: { orgId: Id; actor: SpaceAccessActor }): Promise<Id[]> {
    const visible = new Set<Id>();
    for (const [spaceId, users] of this.managers) {
      if (users.has(input.actor.userId)) {
        visible.add(spaceId);
      }
    }
    for (const [spaceId, users] of this.viewers) {
      if (users.has(input.actor.userId)) {
        visible.add(spaceId);
      }
    }
    return [...visible];
  }

  async writableSpaceIds(input: { orgId: Id; actor: SpaceAccessActor }): Promise<Id[]> {
    const writable: Id[] = [];
    for (const [spaceId, users] of this.managers) {
      if (users.has(input.actor.userId)) {
        writable.push(spaceId);
      }
    }
    return writable;
  }

  async bindCreator(input: { orgId: Id; spaceId: Id; userId: Id }): Promise<void> {
    this.managers.set(input.spaceId, new Set([input.userId]));
  }

  async read(input: { orgId: Id; spaceId: Id }) {
    return {
      scope: "custom" as const,
      managerUserIds: [...(this.managers.get(input.spaceId) ?? [])],
      viewerUserIds: [...(this.viewers.get(input.spaceId) ?? [])],
    };
  }

  async write(input: {
    orgId: Id;
    spaceId: Id;
    actor: SpaceAccessActor;
    scope: "company" | "custom";
    managerUserIds: Id[];
    viewerUserIds: Id[];
  }) {
    this.managers.set(input.spaceId, new Set(input.managerUserIds));
    this.viewers.set(input.spaceId, new Set(input.viewerUserIds));
    return {
      scope: input.scope,
      managerUserIds: input.managerUserIds,
      viewerUserIds: input.viewerUserIds,
    };
  }
}

describe.skipIf(!url)("namespace crud routes", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let access: MemorySpaceAccess;
  let admin: Tenant;
  let member: Tenant;
  let otherOrg: Tenant;

  beforeAll(async () => {
    const adminDb = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(adminDb);
    await destroyDb(adminDb);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    admin = await seedTenant(db, "tenant-admin", "sys_admin");
    member = await seedTenant(db, "tenant-member", "sys_employee", admin.orgId);
    otherOrg = await seedTenant(db, "tenant-other", "sys_admin");

    access = new MemorySpaceAccess();
    app = createServer({
      service: "namespace-crud-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerTenancyRoutes(app, new TenancyService(new PostgresTenancyRepository(db), access));
  });

  afterAll(async () => {
    await app?.close();
    if (db !== undefined) {
      await destroyDb(db);
    }
    const adminDb = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(adminDb);
    await destroyDb(adminDb);
  });

  function call(
    method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT",
    requestUrl: string,
    payload?: Record<string, unknown>,
    token = admin.token,
  ) {
    return app.inject({
      method,
      url: requestUrl,
      headers: { authorization: `Bearer ${token}` },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  async function createNamespace(
    name: string,
    token = admin.token,
    path = "/v3/namespaces",
  ): Promise<{ id: string; body: NamespaceBody }> {
    const response = await call("POST", path, { name, description: "扫描件与报表" }, token);
    expect(response.statusCode).toBe(200);
    const body = response.json() as NamespaceBody;
    return { id: body.id, body };
  }

  it("creates a namespace with only a name and reads it back", async () => {
    const response = await call("POST", "/v3/namespaces", { name: "Finance" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as NamespaceBody;
    expect(body).toMatchObject({
      name: "Finance",
      description: "",
      status: "active",
      is_admin: true,
    });
    expect(body).not.toHaveProperty("workspace");
    expect(typeof body.id).toBe("string");
    expect(typeof body.created_at).toBe("string");

    const read = await call("GET", `/v3/namespaces/${body.id}`);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      id: body.id,
      name: "Finance",
      description: "",
      status: "active",
      is_admin: true,
    });
  });

  it("binds the creator as namespace manager", async () => {
    const { id } = await createNamespace("Managed");
    const namespaceId = Number(
      (await sql<{ id: string }>`select id from namespaces where public_id = ${id}`.execute(db))
        .rows[0]?.id,
    );
    expect(await access.read({ orgId: admin.orgId, spaceId: namespaceId })).toMatchObject({
      managerUserIds: [admin.userId],
    });
  });

  it("rejects duplicate names inside one org but allows them in another org", async () => {
    await createNamespace("Duplicate");
    const duplicate = await call("POST", "/v3/namespaces", { name: "duplicate" });
    expect(duplicate.statusCode).toBe(409);

    const other = await createNamespace("Duplicate", otherOrg.token);
    expect(other.body.name).toBe("Duplicate");
  });

  it("renames and re-describes a namespace", async () => {
    const { id } = await createNamespace("Ops");

    const response = await call("PATCH", `/v3/namespaces/${id}`, {
      name: "Operations",
      description: "",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id, name: "Operations", description: "" });
  });

  it("archives a namespace and hides it from reads and lists", async () => {
    const { id } = await createNamespace("Temp");

    expect((await call("DELETE", `/v3/namespaces/${id}`)).statusCode).toBe(204);
    expect((await call("GET", `/v3/namespaces/${id}`)).statusCode).toBe(404);

    const list = await call("GET", "/v3/namespaces");
    expect(list.statusCode).toBe(200);
    const ids = (list.json().items as Array<{ id: string }>).map((item) => item.id);
    expect(ids).not.toContain(id);
  });

  it("returns only visible namespaces and forbids viewers from updating or archiving", async () => {
    const { id } = await createNamespace("VisibleToAdmin");
    const hiddenList = await call("GET", "/v3/namespaces", undefined, member.token);
    expect(hiddenList.statusCode).toBe(200);
    expect(hiddenList.json().items).toHaveLength(0);
    expect((await call("GET", `/v3/namespaces/${id}`, undefined, member.token)).statusCode).toBe(
      404,
    );
    expect(
      (await call("PATCH", `/v3/namespaces/${id}`, { name: "Hijack" }, member.token)).statusCode,
    ).toBe(404);
    expect((await call("DELETE", `/v3/namespaces/${id}`, undefined, member.token)).statusCode).toBe(
      404,
    );

    const acl = await call("PUT", `/v3/namespaces/${id}/acl`, {
      public_scope: "custom",
      manager_ids: [admin.employeePublicId],
      scope_ids: [member.employeePublicId],
    });
    expect(acl.statusCode).toBe(200);
    expect(acl.json()).toMatchObject({
      public_scope: "custom",
      manager_ids: [admin.employeePublicId],
      scope_ids: [member.employeePublicId],
    });

    const visibleList = await call("GET", "/v3/namespaces", undefined, member.token);
    expect(visibleList.statusCode).toBe(200);
    expect((visibleList.json().items as Array<{ id: string }>).map((item) => item.id)).toContain(
      id,
    );
    expect(
      (await call("PATCH", `/v3/namespaces/${id}`, { name: "Hijack" }, member.token)).statusCode,
    ).toBe(403);
    expect((await call("DELETE", `/v3/namespaces/${id}`, undefined, member.token)).statusCode).toBe(
      403,
    );
  });

  it("hides another org's namespace behind one 404", async () => {
    const { id } = await createNamespace("Private");
    expect(
      (await call("GET", `/v3/namespaces/${id}`, undefined, otherOrg.token)).statusCode,
    ).toBe(404);
    expect(
      (await call("PATCH", `/v3/namespaces/${id}`, { name: "Hijack" }, otherOrg.token))
        .statusCode,
    ).toBe(404);
    expect(
      (await call("DELETE", `/v3/namespaces/${id}`, undefined, otherOrg.token)).statusCode,
    ).toBe(404);
  });

  it("removes /v3/workspaces and keeps /v3/spaces as a workspace-free alias", async () => {
    expect((await call("GET", "/v3/workspaces")).statusCode).toBe(404);
    expect((await call("POST", "/v3/workspaces", { name: "W" })).statusCode).toBe(404);

    const created = await call("POST", "/v3/spaces", {
      name: "LegacyAlias",
      workspace: "ignored",
    });
    expect(created.statusCode).toBe(200);
    const body = created.json() as NamespaceBody;
    expect(body).toMatchObject({ name: "LegacyAlias", status: "active" });

    const read = await call("GET", `/v3/namespaces/${body.id}`);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({ id: body.id, name: "LegacyAlias" });

    const list = await call("GET", "/v3/spaces?workspace=ignored");
    expect(list.statusCode).toBe(200);
    expect((list.json().items as Array<{ id: string }>).map((item) => item.id)).toContain(body.id);

    expect((await call("DELETE", `/v3/spaces/${body.id}`)).statusCode).toBe(204);
    expect((await call("GET", `/v3/namespaces/${body.id}`)).statusCode).toBe(404);
  });
});

async function seedTenant(
  db: Db,
  label: string,
  sysRole: "sys_admin" | "sys_employee",
  existingOrgId?: number,
): Promise<Tenant> {
  const identity = new PostgresIdentityRepository(db);
  const organizations = new PostgresOrganizationRepository(db);

  const org =
    existingOrgId === undefined
      ? await organizations.createOrganization(label)
      : { id: existingOrgId, publicId: String(existingOrgId), name: label, status: "active" };
  const user = await identity.createUser({ email: `${label}@example.com` });
  const uin = await identity.createUin({
    userId: user.id,
    orgId: org.id,
    subjectType: "company",
    issuer: "corekg",
    name: label,
  });
  const employee = await organizations.createEmployee({
    orgId: org.id,
    userId: user.id,
    uinId: uin.id,
    sysRole,
  });

  const token = `${label}-${randomBytes(8).toString("hex")}`;
  await sql`
    insert into api_keys (public_id, org_id, name, key_prefix, key_hash, created_by, uin_id)
    values (
      ${randomBytes(6).toString("hex")}, ${org.id}, ${label}, ${apiKeyPrefix(token)},
      ${hashToken(token)}, ${user.id}, ${uin.id}
    )
  `.execute(db);

  return { orgId: org.id, userId: user.id, employeePublicId: employee.publicId, token };
}
