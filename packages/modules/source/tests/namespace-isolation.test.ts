import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type ServerConfig,
} from "@corekg/framework";
import { createSourceConnectors } from "@corekg/integrations";
import { createAuthorizer, createPermissionService } from "@corekg/permission";
import { createSourceModule } from "../src/module.js";
import type { SourceAuthenticator } from "../src/interfaces/source.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `sourcens_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("source namespace isolation", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let orgId: number;
  let nsA: number;
  let nsB: number;
  let nsAPublicId: string;
  let nsBPublicId: string;
  let currentUserId = 1;

  const authenticator: SourceAuthenticator = {
    authenticate: async () => {},
    principalOf: () => ({ kind: "user", userId: currentUserId, orgId }),
  };

  const request = async (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    payload?: unknown,
  ) => {
    const response = await app.inject({
      method,
      url: path,
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
    const text = response.body;
    return { status: response.statusCode, body: text === "" ? {} : JSON.parse(text) };
  };

  const addNamespace = async (name: string) => {
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, ${name}) returning id
    `.execute(db);
    const space = await sql<{ id: string; public_id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, ${name})
      returning id, public_id
    `.execute(db);
    const id = Number(space.rows[0]!.id);
    const publicId = space.rows[0]!.public_id;
    await sql`
      insert into namespaces (id, public_id, org_id, name)
      values (${id}, ${publicId}, ${orgId}, ${name})
    `.execute(db);
    return { id, publicId };
  };

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const a = await addNamespace("Alpha");
    const b = await addNamespace("Beta");
    nsA = a.id;
    nsB = b.id;
    nsAPublicId = a.publicId;
    nsBPublicId = b.publicId;

    const permission = createPermissionService(db);
    await permission.seed();
    const owner = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'owner'
    `.execute(db);
    await sql`
      insert into role_bindings
        (public_id, org_id, space_id, namespace_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, 0, 0, 'user', 1, ${Number(owner.rows[0]!.id)})
    `.execute(db);
    const manager = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'manager'
    `.execute(db);
    await sql`
      insert into role_bindings
        (public_id, org_id, space_id, namespace_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, ${nsA}, ${nsA}, 'user', 2, ${Number(manager.rows[0]!.id)})
    `.execute(db);

    const config: ServerConfig = {
      service: "source-namespace-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    createSourceModule({
      connectors: createSourceConnectors(),
      authenticator,
      spaces: {
        resolve: async (_org, ids) =>
          ids.map((publicId) => {
            if (publicId === nsAPublicId) return nsA;
            if (publicId === nsBPublicId) return nsB;
            throw new Error("namespace not found");
          }),
        publicIds: async () =>
          new Map([
            [nsA, nsAPublicId],
            [nsB, nsBPublicId],
          ]),
      },
      authorizer: createAuthorizer(permission),
    }).register?.(app, { config, logger: app.log, db });
  });

  afterAll(async () => {
    await app?.close();
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  it("isolates source lists and duplicate names by namespace", async () => {
    const first = await request("POST", "/v3/sources", {
      namespace_id: nsAPublicId,
      source_type: "manual",
      name: "Shared",
      config: { content: "a" },
    });
    expect(first.status).toBe(201);
    expect(first.body.namespace_id).toBe(nsAPublicId);
    expect(first.body.space_id).toBe(nsAPublicId);

    const second = await request("POST", "/v3/sources", {
      namespace_id: nsBPublicId,
      source_type: "manual",
      name: "Shared",
      config: { content: "b" },
    });
    expect(second.status).toBe(201);

    const duplicate = await request("POST", "/v3/sources", {
      namespace_id: nsAPublicId,
      source_type: "manual",
      name: "Shared",
      config: { content: "c" },
    });
    expect(duplicate.status).toBe(409);

    const listA = await request("GET", `/v3/sources?namespace_id=${nsAPublicId}`);
    expect(listA.status).toBe(200);
    expect(listA.body.items).toHaveLength(1);
    expect(listA.body.items[0].id).toBe(first.body.id);

    const listB = await request("GET", `/v3/sources?namespace_id=${nsBPublicId}`);
    expect(listB.status).toBe(200);
    expect(listB.body.items).toHaveLength(1);
    expect(listB.body.items[0].id).toBe(second.body.id);

    const rows = await sql<{ namespace_id: string; space_id: string }>`
      select namespace_id, space_id from sources where public_id in (${first.body.id}, ${second.body.id})
      order by id
    `.execute(db);
    expect(rows.rows).toEqual([
      { namespace_id: String(nsA), space_id: String(nsA) },
      { namespace_id: String(nsB), space_id: String(nsB) },
    ]);
  });

  it("denies writes and lists outside the caller's namespace", async () => {
    currentUserId = 2;
    try {
      const deniedCreate = await request("POST", "/v3/sources", {
        namespace_id: nsBPublicId,
        source_type: "manual",
        name: "Denied",
        config: { content: "no" },
      });
      expect(deniedCreate.status).toBe(403);

      const deniedList = await request("GET", `/v3/sources?namespace_id=${nsBPublicId}`);
      expect(deniedList.status).toBe(403);

      const allowed = await request("POST", "/v3/sources", {
        namespace_id: nsAPublicId,
        source_type: "manual",
        name: "Allowed",
        config: { content: "yes" },
      });
      expect(allowed.status).toBe(201);
    } finally {
      currentUserId = 1;
    }
  });
});
