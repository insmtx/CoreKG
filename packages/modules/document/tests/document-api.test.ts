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
  type ObjectStoragePort,
  type ServerConfig,
} from "@corekg/framework";
import { createObjectStorage, LocalObjectStorage } from "@corekg/integrations";
import { createAuthorizer, createPermissionService } from "@corekg/permission";
import { createDocumentModule } from "../src/module.js";
import { PostgresDocumentRepository } from "../src/infrastructure/postgres-document.repository.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `docapi_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("document api", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let storage: ObjectStoragePort;
  let storageDir: string;
  let orgId: number;
  let namespacePublicId: string;
  let namespaceId: number;
  let enqueued: number[];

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

    const namespace = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${pid()}, ${orgId}, 'Team') returning id, public_id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
    namespacePublicId = namespace.rows[0]!.public_id;

    const permission = createPermissionService(db);
    await permission.seed();
    const owner = await sql<{ id: string }>`
      select id from roles where org_id = ${orgId} and name = 'owner'
    `.execute(db);
    await sql`
      insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
      values (${pid()}, ${orgId}, 0, 'user', ${admin.userId}, ${Number(owner.rows[0]!.id)})
    `.execute(db);

    storageDir = await mkdtemp(join(tmpdir(), "corekg-docapi-"));
    storage = createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: storageDir });
    enqueued = [];

    const config: ServerConfig = {
      service: "document-api-test",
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
    const module = createDocumentModule({
      storage,
      authenticator: {
        authenticate: async (request) => {
          const token = request.headers.authorization;
          if (token === undefined || !principals.has(token)) {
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
        resolve: async (_org, publicIds) =>
          publicIds.map((publicId) => {
            if (publicId !== namespacePublicId) {
              throw new AppError("not_found", 404, "space not found");
            }
            return namespaceId;
          }),
        publicIds: async () => new Map([[namespaceId, namespacePublicId]]),
      },
      authorizer: createAuthorizer(permission),
      pipelineStarter: {
        start: async (input) => {
          enqueued.push(input.versionId);
          return { runPublicId: `run-${input.versionId}`, runId: input.versionId };
        },
      },
    });
    module.register?.(app, { config, logger: app.log, db });
  });

  afterAll(async () => {
    await app?.close();
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
    await rm(storageDir, { recursive: true, force: true });
  });

  function multipart(
    fields: Record<string, string>,
    file: { name: string; mime: string; body: string },
  ): { payload: Buffer; headers: Record<string, string> } {
    const boundary = `----corekg${pid()}`;
    const chunks: Buffer[] = [];
    for (const [name, value] of Object.entries(fields)) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        ),
      );
    }
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
          `Content-Type: ${file.mime}\r\n\r\n${file.body}\r\n--${boundary}--\r\n`,
      ),
    );
    return {
      payload: Buffer.concat(chunks),
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    };
  }

  function upload(
    token: string,
    name: string,
    body: string,
    fields: Record<string, string> = {},
  ) {
    const form = multipart({ namespace_id: namespacePublicId, ...fields }, {
      name,
      mime: "text/plain",
      body,
    });
    return app.inject({
      method: "POST",
      url: "/v3/documents",
      headers: { ...form.headers, authorization: token },
      payload: form.payload,
    });
  }

  it("rejects uploads above UPLOAD_MAX_BYTES with 413", async () => {
    const limitedConfig: ServerConfig = {
      service: "document-upload-limit-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    const limited = createServer(limitedConfig);
    const module = createDocumentModule({
      storage,
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
      authenticator: {
        authenticate: async () => {},
        principalOf: () => admin,
      },
      spaces: {
        resolve: async (_org, publicIds) => publicIds.map(() => namespaceId),
        publicIds: async () => new Map([[namespaceId, namespacePublicId]]),
      },
      authorizer: createAuthorizer(createPermissionService(db)),
      env: { UPLOAD_MAX_BYTES: "8" },
    });
    module.register?.(limited, { config: limitedConfig, logger: limited.log, db });
    const form = multipart({ namespace_id: namespacePublicId }, {
      name: "big.txt",
      mime: "text/plain",
      body: "x".repeat(1024),
    });
    const response = await limited.inject({
      method: "POST",
      url: "/v3/documents",
      headers: { ...form.headers, authorization: "Bearer admin" },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(413);
    await limited.close();
  });

  it("uploads bytes to storage and deduplicates the same content", async () => {
    enqueued = [];
    const first = await upload("Bearer admin", "report.txt", "hello api");
    expect(first.statusCode).toBe(200);
    const created = first.json() as {
      document: { id: string; title: string };
      version: { id: string; version_no: number; parse_status: string };
      run_id?: string;
    };
    expect(created.document.title).toBe("report.txt");
    expect(created.version.version_no).toBe(1);
    expect(created.version.parse_status).toBe("uploaded");
    expect(created.run_id).toBeDefined();
    expect(enqueued).toHaveLength(1);

    const repo = new PostgresDocumentRepository(db);
    const document = await repo.findDocumentByPublicId(orgId, created.document.id);
    const [uri] = await repo.storageUris(document!.id);
    expect(await storage.get(storage.keyOf(uri!))).toEqual(Buffer.from("hello api"));

    const again = await upload("Bearer admin", "report.txt", "hello api");
    expect(again.statusCode).toBe(200);
    expect((again.json() as { version: { id: string } }).version.id).toBe(created.version.id);
  });

  it("denies callers without a role binding", async () => {
    expect((await upload("Bearer nobody", "denied.txt", "no")).statusCode).toBe(403);
    const list = await app.inject({
      method: "GET",
      url: `/v3/documents?namespace_id=${namespacePublicId}`,
      headers: { authorization: "Bearer nobody" },
    });
    expect(list.statusCode).toBe(403);
  });

  it("lists, trees and reads a document with a signed preview url", async () => {
    const created = await upload("Bearer admin", "list.txt", "listing");
    const publicId = (created.json() as { document: { id: string } }).document.id;

    const list = await app.inject({
      method: "GET",
      url: `/v3/documents?namespace_id=${namespacePublicId}&q=list`,
      headers: { authorization: "Bearer admin" },
    });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: { id: string }[] }).items.map((item) => item.id)).toContain(
      publicId,
    );

    const tree = await app.inject({
      method: "GET",
      url: `/v3/documents/tree?namespace_id=${namespacePublicId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(tree.statusCode).toBe(200);
    const items = (tree.json() as { items: { document_id: string | null }[] }).items;
    expect(items.map((item) => item.document_id)).toContain(publicId);

    const detail = await app.inject({
      method: "GET",
      url: `/v3/documents/${publicId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as { versions: unknown[] }).versions).toHaveLength(1);

    const preview = await app.inject({
      method: "GET",
      url: `/v3/documents/${publicId}/versions/1/preview-url?expires=60`,
      headers: { authorization: "Bearer admin" },
    });
    expect(preview.statusCode).toBe(200);
    const body = preview.json() as { url: string; expires_in: number };
    expect(body.expires_in).toBe(60);
    expect(body.url.startsWith("file://")).toBe(true);

    const content = await app.inject({
      method: "GET",
      url: `/v3/documents/${publicId}/versions/1/content`,
      headers: { authorization: "Bearer admin" },
    });
    expect(content.statusCode).toBe(200);
    expect(content.headers["content-type"]).toContain("text/plain");
    expect(content.headers["content-disposition"]).toContain("inline;");
    expect(content.body).toBe("listing");
  });

  it("reads one tree node with its parent and document", async () => {
    const dir = await app.inject({
      method: "POST",
      url: "/v3/nodes",
      headers: { authorization: "Bearer admin" },
      payload: { namespace_id: namespacePublicId, name: "reports", is_dir: true },
    });
    expect(dir.statusCode).toBe(200);
    const dirBody = dir.json() as { id: string; parent_id: string | null };
    expect(dirBody.parent_id).toBeNull();

    const created = await upload("Bearer admin", "node.txt", "node body", {
      parent_id: dirBody.id,
    });
    const documentPublicId = (created.json() as { document: { id: string } }).document.id;
    const tree = await app.inject({
      method: "GET",
      url: `/v3/documents/tree?namespace_id=${namespacePublicId}&parent_id=${dirBody.id}`,
      headers: { authorization: "Bearer admin" },
    });
    const node = (tree.json() as { items: { id: string; document_id: string | null }[] }).items[0]!;

    const read = await app.inject({
      method: "GET",
      url: `/v3/nodes/${node.id}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      id: node.id,
      parent_id: dirBody.id,
      document_id: documentPublicId,
      is_dir: false,
    });

    const readDir = await app.inject({
      method: "GET",
      url: `/v3/nodes/${dirBody.id}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(readDir.json()).toMatchObject({ id: dirBody.id, is_dir: true, document_id: null });

    const missing = await app.inject({
      method: "GET",
      url: "/v3/nodes/does-not-exist",
      headers: { authorization: "Bearer admin" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("hides a deleted document behind 404", async () => {
    const created = await upload("Bearer admin", "gone.txt", "gone");
    const publicId = (created.json() as { document: { id: string } }).document.id;
    const deleted = await app.inject({
      method: "DELETE",
      url: `/v3/documents/${publicId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(deleted.statusCode).toBe(204);
    const detail = await app.inject({
      method: "GET",
      url: `/v3/documents/${publicId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(detail.statusCode).toBe(404);
  });

  it("requires sys admin for purge", async () => {
    const created = await upload("Bearer admin", "purge-api.txt", "purge");
    const publicId = (created.json() as { document: { id: string } }).document.id;
    const denied = await app.inject({
      method: "POST",
      url: `/v3/documents/${publicId}/purge`,
      headers: { authorization: "Bearer nobody" },
      payload: { force: true, reason: "test" },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("rejects an unknown storage driver", () => {
    expect(() => createObjectStorage({ STORAGE_DRIVER: "ftp" })).toThrow(
      /unsupported STORAGE_DRIVER/,
    );
    expect(createObjectStorage({ STORAGE_DRIVER: "local" })).toBeInstanceOf(LocalObjectStorage);
  });
});
