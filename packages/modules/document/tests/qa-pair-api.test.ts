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
const schema = `qaapi_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("qa pair api", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let storage: ObjectStoragePort;
  let storageDir: string;
  let orgId: number;
  let namespacePublicId: string;
  let namespaceId: number;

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
      values (${pid()}, ${orgId}, 'FAQ')
      returning id, public_id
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

    storageDir = await mkdtemp(join(tmpdir(), "corekg-qaapi-"));
    storage = createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: storageDir });

    const config: ServerConfig = {
      service: "qa-pair-api-test",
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
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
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
            throw new AppError("unauthenticated", 401, "unauthenticated");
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

  function multipart(fields: Record<string, string>, file: { name: string; body: string }) {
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
          `Content-Type: text/csv\r\n\r\n${file.body}\r\n--${boundary}--\r\n`,
      ),
    );
    return {
      payload: Buffer.concat(chunks),
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    };
  }

  async function create(token: string, body: Record<string, unknown>) {
    return app.inject({
      method: "POST",
      url: "/v3/qa-pairs",
      headers: { authorization: token, "content-type": "application/json" },
      payload: JSON.stringify({ namespace_id: namespacePublicId, ...body }),
    });
  }

  it("creates a pair with sub questions and lists them back", async () => {
    const response = await create("Bearer admin", {
      question: "How do I reset the password?",
      answer: "Use the reset link on the login page.",
      sub_questions: ["password reset", "forgot password", "password reset"],
    });
    expect(response.statusCode).toBe(201);
    const created = response.json() as {
      id: string;
      question: string;
      enabled: boolean;
      sub_questions: Array<{ id: string; question: string }>;
    };
    expect(created.question).toBe("How do I reset the password?");
    expect(created.enabled).toBe(true);
    expect(created.sub_questions).toHaveLength(2);

    const list = await app.inject({
      method: "GET",
      url: `/v3/qa-pairs?namespace_id=${namespacePublicId}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(list.statusCode).toBe(200);
    const page = list.json() as { items: Array<{ id: string; sub_questions: unknown[] }>; total: number };
    expect(page.total).toBe(1);
    expect(page.items[0]!.id).toBe(created.id);
    expect(page.items[0]!.sub_questions).toHaveLength(2);

    const search = await app.inject({
      method: "GET",
      url: `/v3/qa-pairs?namespace_id=${namespacePublicId}&q=reset`,
      headers: { authorization: "Bearer admin" },
    });
    expect((search.json() as { total: number }).total).toBe(1);
    const miss = await app.inject({
      method: "GET",
      url: `/v3/qa-pairs?namespace_id=${namespacePublicId}&q=invoice`,
      headers: { authorization: "Bearer admin" },
    });
    expect((miss.json() as { total: number }).total).toBe(0);
  });

  it("updates the main pair, diffs sub questions and toggles enable", async () => {
    const created = (
      await create("Bearer admin", {
        question: "Where is the office?",
        answer: "Next to the station.",
        sub_questions: ["office address", "office location"],
      })
    ).json() as { id: string; sub_questions: Array<{ id: string; question: string }> };
    const [keep, drop] = created.sub_questions;

    const patched = await app.inject({
      method: "PATCH",
      url: `/v3/qa-pairs/${created.id}`,
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: JSON.stringify({
        question: "Where is the head office?",
        answer: "Next to the central station.",
        sub_questions: [
          { id: keep!.id, question: "head office address" },
          { id: drop!.id, question: "office location", deleted: true },
          { question: "how to find the office" },
        ],
      }),
    });
    expect(patched.statusCode).toBe(200);
    const body = patched.json() as {
      question: string;
      answer: string;
      sub_questions: Array<{ question: string }>;
    };
    expect(body.question).toBe("Where is the head office?");
    expect(body.answer).toBe("Next to the central station.");
    expect(body.sub_questions.map((item) => item.question).sort()).toEqual([
      "head office address",
      "how to find the office",
    ]);

    const disabled = await app.inject({
      method: "PATCH",
      url: `/v3/qa-pairs/${created.id}`,
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: JSON.stringify({ enabled: false }),
    });
    expect((disabled.json() as { enabled: boolean }).enabled).toBe(false);

    const listed = await app.inject({
      method: "GET",
      url: `/v3/qa-pairs?namespace_id=${namespacePublicId}&q=head`,
      headers: { authorization: "Bearer admin" },
    });
    expect((listed.json() as { items: Array<{ enabled: boolean }> }).items[0]!.enabled).toBe(false);

    const toggled = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/enabled",
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: JSON.stringify({ namespace_id: namespacePublicId, ids: [created.id], enabled: true }),
    });
    expect((toggled.json() as { changed: number }).changed).toBe(1);
  });

  it("previews a CSV import and commits the accepted rows", async () => {
    const form = multipart(
      { namespace_id: namespacePublicId },
      { name: "qa.csv", body: "question,answer\nWhat is the SLA?,24 hours\n,ignored\nWhat is the price?,10 EUR\n" },
    );
    const preview = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import",
      headers: { ...form.headers, authorization: "Bearer admin" },
      payload: form.payload,
    });
    expect(preview.statusCode).toBe(200);
    const items = (preview.json() as { items: Array<{ question: string; answer: string }> }).items;
    expect(items).toEqual([
      { question: "What is the SLA?", answer: "24 hours" },
      { question: "What is the price?", answer: "10 EUR" },
    ]);

    const committed = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/bulk",
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: JSON.stringify({ namespace_id: namespacePublicId, items }),
    });
    expect(committed.statusCode).toBe(201);
    expect((committed.json() as { created: number }).created).toBe(2);
  });

  it("rejects an invalid bulk batch without partial writes", async () => {
    const rejected = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/bulk",
      headers: { authorization: "Bearer admin", "content-type": "application/json" },
      payload: JSON.stringify({
        namespace_id: namespacePublicId,
        items: [
          { question: "Atomic question one", answer: "Answer one" },
          { question: "Atomic question two", answer: "   " },
        ],
      }),
    });
    expect(rejected.statusCode).toBe(400);
    const list = await app.inject({
      method: "GET",
      url: `/v3/qa-pairs?namespace_id=${namespacePublicId}&q=Atomic`,
      headers: { authorization: "Bearer admin" },
    });
    expect((list.json() as { total: number }).total).toBe(0);
  });

  it("deletes a pair together with its sub questions", async () => {
    const created = (
      await create("Bearer admin", {
        question: "Delete me",
        answer: "Gone soon",
        sub_questions: ["remove me"],
      })
    ).json() as { id: string };

    const deleted = await app.inject({
      method: "DELETE",
      url: `/v3/qa-pairs/${created.id}`,
      headers: { authorization: "Bearer admin" },
    });
    expect(deleted.statusCode).toBe(204);

    const list = await app.inject({
      method: "GET",
      url: `/v3/qa-pairs?namespace_id=${namespacePublicId}&q=Delete me`,
      headers: { authorization: "Bearer admin" },
    });
    expect((list.json() as { total: number }).total).toBe(0);
    const children = await sql<{ count: string }>`
      select count(*)::text as count from qa_pairs where question = 'remove me'
    `.execute(db);
    expect(children.rows[0]!.count).toBe("0");
  });

  it("denies readers without a role binding", async () => {
    const list = await app.inject({
      method: "GET",
      url: `/v3/qa-pairs?namespace_id=${namespacePublicId}`,
      headers: { authorization: "Bearer nobody" },
    });
    expect(list.statusCode).toBe(403);
    const write = await create("Bearer nobody", { question: "q", answer: "a" });
    expect(write.statusCode).toBe(403);
  });
});
