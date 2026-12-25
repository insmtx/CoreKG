import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  IMPORT_MAX_FILE_BYTES,
  IMPORT_MAX_ITEMS,
  IMPORT_MAX_TEXT_CHARS,
  createDb,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type NamespacePluginGate,
  type ServerConfig,
} from "@corekg/framework";
import { createObjectStorage } from "@corekg/integrations";
import { createAuthorizer, createPermissionService } from "@corekg/permission";
import { DocumentService } from "../src/application/document-service.js";
import { QaPairService } from "../src/application/qa-pair-service.js";
import { TagService } from "../src/application/tag-service.js";
import { PostgresQaPairRepository } from "../src/infrastructure/postgres-qa-pair.repository.js";
import { PostgresTagRepository } from "../src/infrastructure/postgres-tag.repository.js";
import { createDocumentIngest } from "../src/document-ingest.js";
import { createDocumentModule } from "../src/module.js";
import {
  documentExcelManifest,
  documentManifests,
  documentQaManifest,
  documentTagsManifest,
} from "../src/index.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";

// Capability plugins are disabled here; reads must keep working and writes fail
// with 409 plugin_disabled:<key> before touching the database.
const disabledKeys = new Set(["document.tags", "document.qa", "document.excel", "source.file"]);
const disabledGate: NamespacePluginGate = {
  isEnabled: async (_ns, key) => !disabledKeys.has(key),
  isAnyEnabled: async (_ns, keys) => keys.some((key) => !disabledKeys.has(key)),
  requireEnabled: async (_ns, key) => {
    if (disabledKeys.has(key)) {
      throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
    }
  },
};

const gateOnlyDisabled = (...keys: string[]): NamespacePluginGate => {
  const disabled = new Set(keys);
  return {
    isEnabled: async (_ns, key) => !disabled.has(key),
    isAnyEnabled: async (_ns, candidateKeys) => candidateKeys.some((key) => !disabled.has(key)),
    requireEnabled: async (_ns, key) => {
      if (disabled.has(key)) {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      }
    },
  };
};

describe("document capability manifests", () => {
  it("matches the declared keys and resource types", () => {
    expect(documentTagsManifest.key).toBe("document.tags");
    expect(documentExcelManifest.key).toBe("document.excel");
    expect(documentQaManifest.key).toBe("document.qa");
    expect(documentTagsManifest.resourceTypes).toEqual(["tag_group", "tag"]);
    expect(documentExcelManifest.resourceTypes).toEqual(["excel_sheet"]);
    expect(documentQaManifest.resourceTypes).toEqual(["qa_pair"]);
    expect(documentTagsManifest.ui).toEqual({ entry: "tags" });
    expect(documentExcelManifest.ui).toEqual({ entry: "excel" });
    expect(documentQaManifest.ui).toEqual({ entry: "qa" });
    expect(documentManifests.map((manifest) => manifest.key).sort()).toEqual([
      "document.excel",
      "document.qa",
      "document.tags",
    ]);
  });

  it("declares smart import targets for tags and qa but not excel", () => {
    const limits = {
      formats: ["txt", "csv", "xlsx"],
      maxFileBytes: IMPORT_MAX_FILE_BYTES,
      maxTextChars: IMPORT_MAX_TEXT_CHARS,
      maxItems: IMPORT_MAX_ITEMS,
    };
    expect(documentTagsManifest.import).toEqual({
      ...limits,
      targets: [
        { key: "tags", previewPath: "/v3/tags/import/preview", bulkPath: "/v3/tags/bulk" },
      ],
    });
    expect(documentQaManifest.import).toEqual({
      ...limits,
      targets: [
        { key: "qa", previewPath: "/v3/qa-pairs/import/preview", bulkPath: "/v3/qa-pairs/bulk" },
      ],
    });
    expect(documentExcelManifest.import).toBeUndefined();
  });

  it("shares the capability manifest shape", () => {
    for (const manifest of documentManifests) {
      expect(manifest.version).toBe("1.0.0");
      expect(manifest.kinds).toEqual(["capability"]);
      expect(manifest.inputs).toEqual([]);
      expect(manifest.outputs).toEqual([]);
      expect(manifest.defaultEnabled).toBe(true);
      expect(manifest.configSchema.safeParse({}).success).toBe(true);
      expect(manifest.configSchema.safeParse({ extra: 1 }).success).toBe(false);
    }
  });
});

describe("DocumentService content gating", () => {
  const fakeDb = {
    transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
  } as unknown as Db;

  const makeService = (gate: NamespacePluginGate) => {
    const spy = { createDocument: 0, put: 0 };
    const repository = {
      findNodeByName: async () => {
        throw new Error("repository touched before gate");
      },
      createDocument: async () => {
        spy.createDocument += 1;
        throw new Error("not reached");
      },
    } as never;
    const service = new DocumentService({
      db: fakeDb,
      repository,
      storage: {
        async put() {
          spy.put += 1;
          return { uri: "s3://x" };
        },
      } as never,
      outbox: { async append() {} } as never,
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
      gate,
    });
    return { service, spy };
  };

  const excelMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  it("rejects an excel upload with plugin_disabled:document.excel when only excel is disabled", async () => {
    const { service, spy } = makeService(gateOnlyDisabled("document.excel"));
    await expect(
      service.create({
        orgId: 1,
        namespaceId: 100,
        actorId: 1,
        title: "sheet.xlsx",
        parentId: null,
        fileName: "sheet.xlsx",
        mimeType: excelMime,
        body: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:document.excel" });
    expect(spy.createDocument).toBe(0);
    expect(spy.put).toBe(0);
  });

  it("rejects an excel upload with source.file disabled before checking document.excel", async () => {
    const { service, spy } = makeService(gateOnlyDisabled("source.file"));
    await expect(
      service.create({
        orgId: 1,
        namespaceId: 100,
        actorId: 1,
        title: "sheet.xlsx",
        parentId: null,
        fileName: "sheet.xlsx",
        mimeType: excelMime,
        body: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:source.file" });
    expect(spy.createDocument).toBe(0);
    expect(spy.put).toBe(0);
  });

  it("rejects a text upload with plugin_disabled:source.file before writing", async () => {
    const { service, spy } = makeService(disabledGate);
    await expect(
      service.create({
        orgId: 1,
        namespaceId: 100,
        actorId: 1,
        title: "note.txt",
        parentId: null,
        fileName: "note.txt",
        mimeType: "text/plain",
        body: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:source.file" });
    expect(spy.createDocument).toBe(0);
  });

  it("gates addVersion the same way", async () => {
    const excelOnly = makeService(gateOnlyDisabled("document.excel"));
    await expect(
      excelOnly.service.addVersion(1, 100, "doc_1", {
        actorId: 1,
        fileName: "sheet.xlsx",
        mimeType: excelMime,
        body: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:document.excel" });
    expect(excelOnly.spy.createDocument).toBe(0);

    const sourceOff = makeService(gateOnlyDisabled("source.file"));
    await expect(
      sourceOff.service.addVersion(1, 100, "doc_1", {
        actorId: 1,
        fileName: "sheet.xlsx",
        mimeType: excelMime,
        body: Buffer.from("x"),
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:source.file" });
    expect(sourceOff.spy.createDocument).toBe(0);
  });
});

describe("createDocumentIngest content gating", () => {
  const fakeDb = {
    transaction: () => ({ execute: async (fn: (trx: unknown) => Promise<unknown>) => fn({}) }),
  } as unknown as Db;
  const excelMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  const makeIngest = (gate: NamespacePluginGate = disabledGate) => {
    let put = 0;
    const ingest = createDocumentIngest({
      db: fakeDb,
      storage: {
        async put() {
          put += 1;
          return { uri: "s3://x" };
        },
      } as never,
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
      gate,
    });
    return { ingest, putCalls: () => put };
  };

  it("rejects an excel sync ingest with plugin_disabled:document.excel before writing", async () => {
    const { ingest, putCalls } = makeIngest(gateOnlyDisabled("document.excel"));
    await expect(
      ingest.create({
        orgId: 1,
        namespaceId: 100,
        sourceId: 5,
        title: "sheet.xlsx",
        fileName: "sheet.xlsx",
        mimeType: excelMime,
        body: Buffer.from("x"),
        actorId: 1,
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:document.excel" });
    expect(putCalls()).toBe(0);
  });

  it("rejects an excel sync ingest with plugin_disabled:source.file when source.file is disabled", async () => {
    const { ingest, putCalls } = makeIngest(gateOnlyDisabled("source.file"));
    await expect(
      ingest.create({
        orgId: 1,
        namespaceId: 100,
        sourceId: 5,
        title: "sheet.xlsx",
        fileName: "sheet.xlsx",
        mimeType: excelMime,
        body: Buffer.from("x"),
        actorId: 1,
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:source.file" });
    expect(putCalls()).toBe(0);
  });

  it("rejects a text sync ingest with plugin_disabled:source.file before writing", async () => {
    const { ingest, putCalls } = makeIngest();
    await expect(
      ingest.addVersion({
        orgId: 1,
        namespaceId: 100,
        documentPublicId: "doc_1",
        fileName: "note.txt",
        mimeType: "text/plain",
        body: Buffer.from("x"),
        actorId: 1,
      }),
    ).rejects.toMatchObject({ status: 409, message: "plugin_disabled:source.file" });
    expect(putCalls()).toBe(0);
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `docgate_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("tag and qa route gating", () => {
  let db: Db;
  let app: ReturnType<typeof createServer>;
  let storageDir: string;
  let orgId: number;
  let namespaceId: number;
  let namespacePublicId: string;
  let gatewayCalls = 0;

  const admin: DocumentPrincipal = { kind: "user", userId: 1, orgId: 0, sysRole: "sys_admin" };

  const request = async (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    payload?: unknown,
  ) => {
    const response = await app.inject({
      method,
      url: path,
      headers: { authorization: "Bearer admin" },
      ...(payload === undefined ? {} : { payload: payload as never }),
    });
    return {
      status: response.statusCode,
      body: response.body === "" ? {} : (JSON.parse(response.body) as Record<string, unknown>),
    };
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
    admin.orgId = orgId;

    const namespace = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name) values (${pid()}, ${orgId}, 'Gate')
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

    // Seed existing rows through the services directly (the route gate is off-limits).
    await new TagService(db, new PostgresTagRepository(db)).createGroup(orgId, namespaceId, 1, "Seed");
    await new QaPairService({ db, repository: new PostgresQaPairRepository(db) }).create({
      orgId,
      namespaceId,
      actorId: 1,
      question: "Seed question",
      answer: "Seed answer",
    });

    storageDir = await mkdtemp(join(tmpdir(), "corekg-docgate-"));
    const config: ServerConfig = {
      service: "document-plugin-gate-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    };
    app = createServer(config);
    createDocumentModule({
      storage: createObjectStorage({ STORAGE_DRIVER: "local", LOCAL_STORAGE_DIR: storageDir }),
      pipelineStarter: { start: async () => ({ runPublicId: "run-test", runId: 1 }) },
      gate: disabledGate,
      authenticator: {
        authenticate: async (request) => {
          if (request.headers.authorization !== "Bearer admin") {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: () => admin,
      },
      spaces: {
        resolve: async (_org, publicIds) =>
          publicIds.map((publicId) => {
            if (publicId !== namespacePublicId) {
              throw new AppError("not_found", 404, "namespace_not_found");
            }
            return namespaceId;
          }),
        publicIds: async () => new Map([[namespaceId, namespacePublicId]]),
      },
      gateway: {
        chat: async () => {
          gatewayCalls += 1;
          return { content: "[]" };
        },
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

  it("blocks tag-group writes and keeps reads available", async () => {
    const created = await request("POST", "/v3/tag-groups", {
      name: "Blocked",
      namespace_id: namespacePublicId,
    });
    expect(created.status).toBe(409);
    expect(created.body).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:document.tags",
    });

    const listed = await request("GET", `/v3/tag-groups?namespace_id=${namespacePublicId}`);
    expect(listed.status).toBe(200);
    const items = listed.body.items as Array<{ name: string }>;
    expect(items.map((item) => item.name)).toContain("Seed");
  });

  it("blocks tag smart import preview and bulk before model calls or writes", async () => {
    const preview = await request("POST", "/v3/tags/import/preview", {
      namespace_id: namespacePublicId,
      text: "技术 检索",
    });
    expect(preview.status).toBe(409);
    expect(preview.body).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:document.tags",
    });
    expect(gatewayCalls).toBe(0);

    const bulk = await request("POST", "/v3/tags/bulk", {
      namespace_id: namespacePublicId,
      items: [{ group: "BlockedGroup", name: "BlockedTag" }],
    });
    expect(bulk.status).toBe(409);
    expect(bulk.body).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:document.tags",
    });
    expect(gatewayCalls).toBe(0);

    const listed = await request(
      "GET",
      `/v3/tag-groups?namespace_id=${namespacePublicId}`,
    );
    expect(
      (listed.body.items as Array<{ name: string }>).map((item) => item.name),
    ).not.toContain("BlockedGroup");
  });

  it("blocks qa smart import preview before model calls or writes", async () => {
    const before = gatewayCalls;
    const preview = await request("POST", "/v3/qa-pairs/import/preview", {
      namespace_id: namespacePublicId,
      text: "How to reset?",
    });
    expect(preview.status).toBe(409);
    expect(preview.body).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:document.qa",
    });
    expect(gatewayCalls).toBe(before);
  });

  it("blocks qa writes and keeps reads available", async () => {
    const created = await request("POST", "/v3/qa-pairs", {
      namespace_id: namespacePublicId,
      question: "Blocked?",
      answer: "Blocked",
    });
    expect(created.status).toBe(409);
    expect(created.body).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:document.qa",
    });

    const listed = await request("GET", `/v3/qa-pairs?namespace_id=${namespacePublicId}`);
    expect(listed.status).toBe(200);
    expect((listed.body.items as Array<{ question: string }>).map((item) => item.question)).toContain(
      "Seed question",
    );
  });
});
