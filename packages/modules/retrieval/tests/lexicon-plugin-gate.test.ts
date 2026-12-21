import { randomBytes } from "node:crypto";
import multipart from "@fastify/multipart";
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
  readImportText,
  runMigrations,
  type Db,
  type NamespacePluginGate,
} from "@corekg/framework";
import { LexiconImportService } from "../src/application/lexicon-import-service.js";
import { LexiconService } from "../src/application/lexicon-service.js";
import { PostgresLexiconRepository } from "../src/infrastructure/postgres-lexicon.repository.js";
import { registerLexiconRoutes } from "../src/interfaces/lexicon.routes.js";
import type { RetrievalPrincipal } from "../src/interfaces/retrieval.routes.js";
import { retrievalLexiconManifest } from "../src/index.js";

const readLexiconImportText = (fileName: string, body: Buffer): Promise<string> =>
  readImportText(fileName, body, { errorPrefix: "lexicon_import" });

const lexiconGate: NamespacePluginGate = {
  isEnabled: async (_ns, key) => key !== "retrieval.lexicon",
  isAnyEnabled: async (_ns, keys) => keys.some((key) => key !== "retrieval.lexicon"),
  requireEnabled: async (_ns, key) => {
    if (key === "retrieval.lexicon") {
      throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
    }
  },
};

describe("retrieval lexicon manifest", () => {
  it("declares the lexicon capability", () => {
    expect(retrievalLexiconManifest.key).toBe("retrieval.lexicon");
    expect(retrievalLexiconManifest.kinds).toEqual(["capability"]);
    expect(retrievalLexiconManifest.resourceTypes).toEqual(["lexicon_entry"]);
    expect(retrievalLexiconManifest.ui).toEqual({ entry: "lexicon" });
    expect(retrievalLexiconManifest.version).toBe("1.0.0");
    expect(retrievalLexiconManifest.inputs).toEqual([]);
    expect(retrievalLexiconManifest.outputs).toEqual([]);
    expect(retrievalLexiconManifest.defaultEnabled).toBe(true);
    expect(retrievalLexiconManifest.configSchema.safeParse({}).success).toBe(true);
    expect(retrievalLexiconManifest.configSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it("declares smart import targets for synonyms and terms", () => {
    expect(retrievalLexiconManifest.import).toEqual({
      formats: ["txt", "csv", "xlsx"],
      maxFileBytes: IMPORT_MAX_FILE_BYTES,
      maxTextChars: IMPORT_MAX_TEXT_CHARS,
      maxItems: IMPORT_MAX_ITEMS,
      targets: [
        {
          key: "synonyms",
          previewPath: "/v3/lexicon/synonyms/import/preview",
          bulkPath: "/v3/lexicon/synonyms/bulk",
        },
        {
          key: "terms",
          previewPath: "/v3/lexicon/terms/import/preview",
          bulkPath: "/v3/lexicon/terms/bulk",
        },
      ],
    });
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `lexgate_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("lexicon route gating", () => {
  let db: Db;
  let service: LexiconService;
  let app: ReturnType<typeof createServer>;
  let orgId: number;
  let namespaceId: number;
  let namespacePublicId: string;
  let previewCalls = 0;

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
    const namespace = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name) values (${pid()}, ${orgId}, 'Gate')
      returning id, public_id
    `.execute(db);
    namespaceId = Number(namespace.rows[0]!.id);
    namespacePublicId = namespace.rows[0]!.public_id;

    service = new LexiconService(new PostgresLexiconRepository(db));
    // Seed an existing entry through the service; the route gate stays off-limits.
    await service.create({
      orgId,
      namespaceId,
      kind: "synonym",
      createdBy: 1,
      word: "Seed",
      childWords: ["Seeded"],
    });

    const admin: RetrievalPrincipal = { kind: "user", userId: 1, orgId };
    app = createServer({
      service: "lexicon-plugin-gate-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    app.register(multipart);
    registerLexiconRoutes(app, {
      service,
      importer: {
        preview: async () => {
          previewCalls += 1;
          return { items: [], total: 0 };
        },
        previewTerms: async () => {
          previewCalls += 1;
          return { items: [], total: 0 };
        },
      } as unknown as LexiconImportService,
      readFile: readLexiconImportText,
      gate: lexiconGate,
      authenticator: {
        authenticate: async (request) => {
          if (request.headers.authorization !== "admin") {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: () => admin,
      },
      spaces: {
        resolve: async (_orgId, publicIds) =>
          publicIds.map((publicId) => {
            if (publicId !== namespacePublicId) {
              throw new AppError("not_found", 404, "namespace_not_found");
            }
            return namespaceId;
          }),
        publicIds: async () => new Map([[namespaceId, namespacePublicId]]),
      },
      authorizer: { require: async () => undefined },
    });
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

  it("blocks lexicon writes and keeps reads available", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms",
      headers: { authorization: "admin" },
      payload: { word: "Blocked", child_words: ["Blocked"], namespace_id: namespacePublicId },
    });
    expect(created.statusCode).toBe(409);
    expect(created.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:retrieval.lexicon",
    });

    const preview = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      headers: { authorization: "admin" },
      payload: { text: "知识库 文档库", namespace_id: namespacePublicId },
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.json()).toMatchObject({ code: "plugin_disabled" });
    expect(previewCalls).toBe(0);

    const bulk = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/bulk",
      headers: { authorization: "admin" },
      payload: {
        items: [{ word: "Blocked", child_words: ["Blocked"] }],
        namespace_id: namespacePublicId,
      },
    });
    expect(bulk.statusCode).toBe(409);
    expect(bulk.json()).toMatchObject({ code: "plugin_disabled" });

    const termPreview = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/import/preview",
      headers: { authorization: "admin" },
      payload: { text: "RAG 检索增强生成", namespace_id: namespacePublicId },
    });
    expect(termPreview.statusCode).toBe(409);
    expect(termPreview.json()).toMatchObject({ code: "plugin_disabled" });
    expect(previewCalls).toBe(0);

    const termBulk = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/bulk",
      headers: { authorization: "admin" },
      payload: {
        items: [{ word: "RAG", description: "检索增强生成" }],
        namespace_id: namespacePublicId,
      },
    });
    expect(termBulk.statusCode).toBe(409);
    expect(termBulk.json()).toMatchObject({ code: "plugin_disabled" });

    const listed = await app.inject({
      method: "GET",
      url: `/v3/lexicon/synonyms?namespace_id=${namespacePublicId}`,
      headers: { authorization: "admin" },
    });
    expect(listed.statusCode).toBe(200);
    const body = listed.json() as { total: number; items: Array<{ word: string }> };
    expect(body.total).toBe(1);
    expect(body.items.map((item) => item.word)).toContain("Seed");
  });
});
