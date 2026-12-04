import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createDb,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type ServerConfig,
} from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { createAuthorizer, createPermissionService } from "@corekg/permission";
import { createDocumentModule } from "../src/module.js";
import { PostgresExcelRepository } from "../src/infrastructure/postgres-excel.repository.js";
import { buildExcelColumns } from "../src/domain/excel.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `doce2e_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("document end to end", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let storageDir: string;
  let orgId: number;
  let spaceId: number;
  let spacePublicId: string;
  let dataTable: string;
  let excelDocumentPublicId: string;

  const admin: DocumentPrincipal = { kind: "user", userId: 1, orgId: 0, sysRole: "sys_admin" };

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
    admin.orgId = orgId;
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
      values (${pid()}, ${orgId}, 0, 'user', ${admin.userId}, ${Number(owner.rows[0]!.id)})
    `.execute(db);

    const document = await sql<{ id: string; public_id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values (${pid()}, ${orgId}, ${spaceId}, 'people.xlsx', 'text/csv')
      returning id, public_id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    excelDocumentPublicId = document.rows[0]!.public_id;
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        size, mime_type, storage_uri, content_kind
      ) values (${pid()}, ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()},
        5, 'text/csv', 'local://people.csv', 'excel')
      returning id
    `.execute(db);
    const [sheet] = await db.transaction().execute((trx) =>
      new PostgresExcelRepository(db).importSheets(
        trx,
        {
          documentId,
          documentVersionId: Number(version.rows[0]!.id),
          orgId,
          spaceId,
        },
        [
          {
            index: 0,
            name: "People",
            headerRow: 1,
            columns: buildExcelColumns(["name", "age"]),
            rows: [["alice", "30"]],
          },
        ],
      ),
    );
    dataTable = sheet!.dataTable;

    storageDir = await mkdtemp(join(tmpdir(), "corekg-doce2e-"));
    const config: ServerConfig = {
      service: "document-e2e",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    createDocumentModule({
      storage: new LocalObjectStorage(storageDir),
      authenticator: {
        authenticate: async (request) => {
          if (request.headers.authorization !== "Bearer admin") {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: () => admin,
      },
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

  function upload(name: string, body: string) {
    const boundary = `----corekg${pid()}`;
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="space_id"\r\n\r\n${spacePublicId}\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n` +
          `Content-Type: text/plain\r\n\r\n${body}\r\n--${boundary}--\r\n`,
      ),
    ]);
    return app.inject({
      method: "POST",
      url: "/v3/documents",
      headers: {
        authorization: "Bearer admin",
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload,
    });
  }

  it("keeps one document and one version for concurrent identical uploads", async () => {
    const responses = await Promise.all([
      upload("race.txt", "same bytes"),
      upload("race.txt", "same bytes"),
      upload("race.txt", "same bytes"),
    ]);
    const bodies = responses.map((response) => {
      expect(response.statusCode).toBe(200);
      return response.json() as { document: { id: string }; version: { id: string } };
    });
    expect(new Set(bodies.map((body) => body.document.id)).size).toBe(1);
    expect(new Set(bodies.map((body) => body.version.id)).size).toBe(1);

    const counts = await sql<{ documents: string; versions: string; events: string }>`
      select
        (select count(*) from documents where title = 'race.txt') as documents,
        (select count(*) from document_versions v join documents d on d.id = v.document_id
          where d.title = 'race.txt') as versions,
        (select count(*) from outbox_events o join documents d on d.id = o.aggregate_id
          where o.event_type = 'document.uploaded' and d.title = 'race.txt') as events
    `.execute(db);
    expect(counts.rows[0]).toEqual({ documents: "1", versions: "1", events: "1" });
  });

  it("drops the generated Excel table when purging a document", async () => {
    const deleted = await app.inject({
      method: "DELETE",
      url: `/v3/documents/${excelDocumentPublicId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(deleted.statusCode).toBe(204);

    const missing = await app.inject({
      method: "GET",
      url: `/v3/documents/${excelDocumentPublicId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(missing.statusCode).toBe(404);

    const purged = await app.inject({
      method: "POST",
      url: `/v3/documents/${excelDocumentPublicId}/purge`,
      headers: { authorization: "Bearer admin" },
      payload: { force: true, reason: "test cleanup" },
    });
    expect(purged.statusCode).toBe(204);

    const table = await sql<{ name: string | null }>`
      select to_regclass(${dataTable})::text as name
    `.execute(db);
    expect(table.rows[0]!.name).toBeNull();
    const sheets = await sql<{ count: string }>`
      select count(*) from excel_sheets where document_id is not null
        and data_table = ${dataTable}
    `.execute(db);
    expect(sheets.rows[0]!.count).toBe("0");
  });
});
