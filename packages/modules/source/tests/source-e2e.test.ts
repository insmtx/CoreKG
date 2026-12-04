import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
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
import { createObjectStorage, createSourceConnectors } from "@corekg/integrations";
import { createDocumentIngest } from "@corekg/document";
import { createAuthorizer, createPermissionService } from "@corekg/permission";
import { createSourceModule, createSourceSyncService } from "../src/module.js";
import type { SourceAuthenticator } from "../src/interfaces/source.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `sourcee2e_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("source end to end", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let storageDir: string;
  let orgId: number;
  let spaceId: number;
  let spacePublicId: string;
  let authenticator: SourceAuthenticator;
  let currentUserId = 1;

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
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string; public_id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team')
      returning id, public_id
    `.execute(db);
    spaceId = Number(space.rows[0]!.id);
    spacePublicId = space.rows[0]!.public_id;

    const permission = createPermissionService(db);
    await permission.seed();
    const owner = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'owner'
    `.execute(db);
    await sql`
      insert into role_bindings (public_id, org_id, space_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, 0, 'user', 1, ${Number(owner.rows[0]!.id)})
    `.execute(db);

    authenticator = {
      authenticate: async () => {},
      principalOf: () => ({ kind: "user", userId: currentUserId, orgId }),
    };
    storageDir = await mkdtemp(join(tmpdir(), "corekg-sourcee2e-"));
    const config: ServerConfig = {
      service: "source-e2e",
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
        resolve: async (_org, ids) => ids.map(() => spaceId),
        publicIds: async () => new Map([[spaceId, spacePublicId]]),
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
    if (storageDir !== undefined) {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it("creates a manual source, syncs it and lands a document", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v3/sources",
      payload: {
        space_id: spacePublicId,
        source_type: "manual",
        name: "manual entry",
        config: { title: "Onboarding", content: "hello from a manual source" },
      },
    });
    expect(created.statusCode).toBe(201);
    const source = created.json() as { id: string; source_type: string };
    expect(source.source_type).toBe("manual");

    const listed = await app.inject({
      method: "GET",
      url: `/v3/sources?space_id=${spacePublicId}`,
    });
    expect(listed.statusCode).toBe(200);
    expect((listed.json() as { items: unknown[] }).items).toHaveLength(1);

    const started = await app.inject({
      method: "POST",
      url: `/v3/sources/${source.id}/sync`,
    });
    expect(started.statusCode).toBe(202);
    const { record } = started.json() as { record: { id: string } };

    const internal = await sql<{ id: string }>`
      select id from sync_records where public_id = ${record.id}
    `.execute(db);
    const sync = createSourceSyncService(
      db,
      createDocumentIngest({
        db,
        storage: createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: storageDir }),
        parseQueue: { enqueue: async () => {} },
      }),
      createSourceConnectors(),
    );
    await sync.run(Number(internal.rows[0]!.id));

    const finished = await sql<{ result: string; created_count: number }>`
      select result, created_count from sync_records where public_id = ${record.id}
    `.execute(db);
    expect(finished.rows[0]).toEqual({ result: "succeeded", created_count: 1 });

    const documents = await sql<{ title: string; source_id: string }>`
      select title, source_id from documents where space_id = ${spaceId}
    `.execute(db);
    expect(documents.rows).toHaveLength(1);
    expect(documents.rows[0]!.title).toBe("Onboarding");
    expect(Number(documents.rows[0]!.source_id)).toBe(
      Number((await sql<{ id: string }>`
        select id from sources where public_id = ${source.id}
      `.execute(db)).rows[0]!.id),
    );

    const versions = await sql<{ count: string }>`
      select count(*) from document_versions v
      join documents d on d.id = v.document_id
      where d.space_id = ${spaceId}
    `.execute(db);
    expect(versions.rows[0]!.count).toBe("1");

    const again = await app.inject({
      method: "POST",
      url: `/v3/sources/${source.id}/sync`,
    });
    expect(again.statusCode).toBe(202);
  });

  it("rejects a literal secret in source config", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/v3/sources",
      payload: {
        space_id: spacePublicId,
        source_type: "database",
        name: "bad db",
        config: {
          dsn_ref: "SOURCE_DB_URL",
          password: "plain",
          schema: "public",
          tables: [{ name: "t", primary_key: "id", columns: ["id"] }],
        },
      },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.stringify(response.json())).not.toContain("plain");
  });

  it("hides sources from a caller without a role binding", async () => {
    currentUserId = 2;
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v3/sources",
        payload: {
          space_id: spacePublicId,
          source_type: "manual",
          name: "denied",
          config: { content: "no" },
        },
      });
      expect(response.statusCode).toBe(403);
    } finally {
      currentUserId = 1;
    }
  });
});
