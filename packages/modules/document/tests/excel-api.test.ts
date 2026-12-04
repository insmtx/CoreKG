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
const schema = `excelapi_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("excel viewer api", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let storageDir: string;
  let orgId: number;
  let spaceId: number;
  let spacePublicId: string;
  let documentPublicId: string;
  let sheetPublicId: string;

  const admin: DocumentPrincipal = { kind: "user", userId: 1, orgId: 0, sysRole: "sys_admin" };
  const nobody: DocumentPrincipal = { kind: "user", userId: 2, orgId: 0 };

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
    nobody.orgId = orgId;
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
      values (${pid()}, ${orgId}, ${spaceId}, 'people.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      returning id, public_id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    documentPublicId = document.rows[0]!.public_id;
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        size, mime_type, storage_uri, content_kind
      ) values (${pid()}, ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()},
        10, 'text/csv', 'local://people.csv', 'excel')
      returning id
    `.execute(db);
    const versionId = Number(version.rows[0]!.id);

    const repository = new PostgresExcelRepository(db);
    const [sheet] = await db.transaction().execute((trx) =>
      repository.importSheets(
        trx,
        { documentId, documentVersionId: versionId, orgId, spaceId },
        [
          {
            index: 0,
            name: "People",
            headerRow: 1,
            columns: buildExcelColumns(["name", "age"]),
            rows: [
              ["alice", "30"],
              ["bob", "41"],
              ["carol", "22"],
            ],
          },
        ],
      ),
    );
    sheetPublicId = sheet!.publicId;

    storageDir = await mkdtemp(join(tmpdir(), "corekg-excelapi-"));
    const config: ServerConfig = {
      service: "excel-api-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    const principals = new Map<string, DocumentPrincipal>([
      ["Bearer admin", admin],
      ["Bearer nobody", nobody],
    ]);
    createDocumentModule({
      storage: new LocalObjectStorage(storageDir),
      authenticator: {
        authenticate: async (request) => {
          if (!principals.has(request.headers.authorization ?? "")) {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: (request) => {
          const principal = principals.get(request.headers.authorization ?? "");
          if (principal === undefined) {
            throw new Error("unauthenticated");
          }
          return principal;
        },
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

  const get = (path: string, bearer = "Bearer admin") =>
    app.inject({ method: "GET", url: path, headers: { authorization: bearer } });

  it("lists sheets with the original header names and physical columns", async () => {
    const response = await get(`/v3/excel/sheets?document_id=${documentPublicId}`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          id: sheetPublicId,
          document_id: documentPublicId,
          sheet_index: 0,
          name: "People",
          header_row: 1,
          total_rows: 3,
          total_columns: 2,
          columns: [
            { source_name: "name", name: "c1", type: "text" },
            { source_name: "age", name: "c2", type: "text" },
          ],
        },
      ],
    });
  });

  it("pages rows and reports the total", async () => {
    const response = await get(
      `/v3/excel/sheets/${sheetPublicId}/rows?offset=1&limit=1`,
    );
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      columns: [
        { source_name: "name", name: "c1", type: "text" },
        { source_name: "age", name: "c2", type: "text" },
      ],
      rows: [["bob", "41"]],
      offset: 1,
      limit: 1,
      total: 3,
    });
  });

  it("rejects a page larger than 200 and a negative offset", async () => {
    expect((await get(`/v3/excel/sheets/${sheetPublicId}/rows?limit=201`)).statusCode).toBe(400);
    expect((await get(`/v3/excel/sheets/${sheetPublicId}/rows?offset=-1`)).statusCode).toBe(400);
  });

  it("hides sheets from a user without read permission", async () => {
    expect(
      (await get(`/v3/excel/sheets?document_id=${documentPublicId}`, "Bearer nobody")).statusCode,
    ).toBe(403);
    expect(
      (await get(`/v3/excel/sheets/${sheetPublicId}/rows`, "Bearer nobody")).statusCode,
    ).toBe(403);
  });

  it("rejects unauthenticated calls", async () => {
    expect((await get(`/v3/excel/sheets?document_id=${documentPublicId}`, "Bearer bad")).statusCode).toBe(
      401,
    );
  });
});
