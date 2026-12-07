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
import { createObjectStorage } from "@corekg/integrations";
import { createAuthorizer, createPermissionService } from "@corekg/permission";
import { createDocumentModule } from "../src/module.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `uploadapi_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("upload api", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let storage: ObjectStoragePort;
  let storageDir: string;
  let orgId: number;
  let spacePublicId: string;
  let spaceId: number;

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
      values (${pid()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id, public_id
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

    storageDir = await mkdtemp(join(tmpdir(), "corekg-uploadapi-"));
    storage = createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: storageDir });

    const config: ServerConfig = {
      service: "upload-api-test",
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
      storage,
      env: { PUBLIC_BASE_URL: "https://files.example.test" },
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
        resolve: async (_org, publicIds) =>
          publicIds.map((publicId) => {
            if (publicId !== spacePublicId) {
              throw new AppError("not_found", 404, "space not found");
            }
            return spaceId;
          }),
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
    await rm(storageDir, { recursive: true, force: true });
  });

  function multipart(
    fields: Record<string, string>,
    fileName: string,
    body: Buffer,
    mime = "image/png",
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
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
            `Content-Type: ${mime}\r\n\r\n`,
        ),
        body,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    );
    return {
      payload: Buffer.concat(chunks),
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    };
  }

  function upload(
    token: string,
    fileName: string,
    body: Buffer,
    fields: Record<string, string> = { kind: "image" },
    mime = "image/png",
  ) {
    const form = multipart(fields, fileName, body, mime);
    return app.inject({
      method: "POST",
      url: "/v3/uploads",
      headers: { ...form.headers, authorization: token },
      payload: form.payload,
    });
  }

  it("stores an image and serves it publicly", async () => {
    const response = await upload("Bearer admin", "pixel.png", PNG);
    expect(response.statusCode).toBe(200);
    const body = response.json<{ id: string; url: string }>();
    expect(body.id).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(body.url).toBe(`https://files.example.test/v3/uploads/${body.id}/content`);

    const content = await app.inject({ method: "GET", url: `/v3/uploads/${body.id}/content` });
    expect(content.statusCode).toBe(200);
    expect(content.headers["content-type"]).toContain("image/png");
    expect(content.rawPayload.equals(PNG)).toBe(true);
  });

  it("rejects a gif image with 400", async () => {
    const response = await upload("Bearer admin", "loop.gif", Buffer.from("gif"), {}, "image/gif");
    expect(response.statusCode).toBe(400);
  });

  it("refuses a space the caller cannot write", async () => {
    const response = await upload("Bearer nobody", "pixel.png", PNG, {
      kind: "image",
      space_id: spacePublicId,
    });
    expect(response.statusCode).toBe(403);
  });

  it("lets only the creator or a space writer delete", async () => {
    const created = await upload("Bearer admin", "pixel.png", PNG);
    const id = created.json<{ id: string }>().id;

    const denied = await app.inject({
      method: "DELETE",
      url: `/v3/uploads/${id}`,
      headers: { authorization: "Bearer nobody" },
    });
    expect(denied.statusCode).toBe(403);

    const removed = await app.inject({
      method: "DELETE",
      url: `/v3/uploads/${id}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(removed.statusCode).toBe(204);

    const gone = await app.inject({ method: "GET", url: `/v3/uploads/${id}/content` });
    expect(gone.statusCode).toBe(404);
  });

  it("returns 404 for an unknown upload", async () => {
    const response = await app.inject({ method: "GET", url: "/v3/uploads/aaaaaaaaaaaa/content" });
    expect(response.statusCode).toBe(404);
  });
});
