import { randomBytes } from "node:crypto";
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
} from "@corekg/framework";
import {
  registerPassagesRoutes,
  type Document,
  type DocumentService,
  type DocumentVersion,
} from "@corekg/document";
import { createPassageList } from "../src/index.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `passages_test_${randomBytes(4).toString("hex")}`;
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("GET /v3/documents/:id/passages", () => {
  let db: Db;
  let orgId: number;
  let spaceId: number;
  let documentId: number;
  let versionId: number;
  let app: ReturnType<typeof createServer>;

  beforeAll(async () => {
    const admin = createDb(url!);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url!);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(import.meta.dirname, "../../../../database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    spaceId = Number(space.rows[0]!.id);
    const document = await sql<{ id: string }>`
      insert into documents (public_id, org_id, space_id, title, mime_type)
      values ('doc1', ${orgId}, ${spaceId}, 'Doc', 'text/plain') returning id
    `.execute(db);
    documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, space_id, document_id, version_no, content_hash,
        storage_uri, mime_type, content_kind
      ) values ('ver1', ${orgId}, ${spaceId}, ${documentId}, 1, ${pid()},
        'file:///tmp/a.txt', 'text/plain', 'text') returning id
    `.execute(db);
    versionId = Number(version.rows[0]!.id);
    await sql`update documents set current_version_id = ${versionId} where id = ${documentId}`.execute(db);
    for (const [publicId, sectionNo, content] of [
      ["psg1", 1, "first"],
      ["psg2", 2, "second"],
    ] as const) {
      await sql`
        insert into passages (
          public_id, org_id, space_id, document_id, document_version_id,
          section_no, content, content_type
        ) values (${publicId}, ${orgId}, ${spaceId}, ${documentId}, ${versionId},
          ${sectionNo}, ${content}, 'text')
      `.execute(db);
    }

    const documentRow = {
      id: documentId,
      publicId: "doc1",
      orgId,
      namespaceId: spaceId,
      spaceId,
      currentVersionId: versionId,
    } as Document;
    const service = {
      async getByPublicId(org: number, publicId: string) {
        if (org !== orgId || publicId !== "doc1") {
          throw new AppError("not_found", 404, "document_not_found");
        }
        return documentRow;
      },
      async versions() {
        return [{ id: versionId, publicId: "ver1", versionNo: 1 }] as DocumentVersion[];
      },
    } as unknown as DocumentService;

    app = createServer({
      service: "passages-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerPassagesRoutes(app, {
      service,
      authenticator: {
        async authenticate(request) {
          if (request.headers.authorization !== "Bearer token") {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: () => ({ kind: "user", userId: 1, orgId }),
      },
      authorizer: { require: async () => undefined },
      passages: createPassageList(db),
    });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
      const admin = createDb(url!);
      await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
      await destroyDb(admin);
    }
  });

  it("lists passages with public ids and no internal ids", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/v3/documents/doc1/passages?version_id=ver1",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          public_id: "psg1",
          section_no: 1,
          content: "first",
          content_type: "text",
          page_start: null,
          page_end: null,
        },
        {
          public_id: "psg2",
          section_no: 2,
          content: "second",
          content_type: "text",
          page_start: null,
          page_end: null,
        },
      ],
      next_cursor: null,
    });
  });

  it("pages with a public cursor", async () => {
    const first = await app.inject({
      method: "GET",
      url: "/v3/documents/doc1/passages?version_id=ver1&limit=1",
      headers: { authorization: "Bearer token" },
    });
    expect(first.json().items).toHaveLength(1);
    expect(first.json().next_cursor).toBe("psg1");

    const second = await app.inject({
      method: "GET",
      url: "/v3/documents/doc1/passages?version_id=ver1&limit=1&cursor=psg1",
      headers: { authorization: "Bearer token" },
    });
    expect(second.json().items.map((item: { public_id: string }) => item.public_id)).toEqual([
      "psg2",
    ]);
  });

  it("404s an unknown version of a known document", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/v3/documents/doc1/passages?version_id=other",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(404);
  });

  it("404s a document in another org", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/v3/documents/other/passages?version_id=ver1",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(404);
  });

  it("requires a credential", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/v3/documents/doc1/passages?version_id=ver1",
    });
    expect(response.statusCode).toBe(401);
  });
});
