import { randomBytes } from "node:crypto";
import multipart from "@fastify/multipart";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createDb,
  createServer,
  destroyDb,
  readImportText,
  runMigrations,
  type Db,
} from "@corekg/framework";
import { LexiconImportService } from "../src/application/lexicon-import-service.js";
import { LexiconService } from "../src/application/lexicon-service.js";
import { PostgresLexiconRepository } from "../src/infrastructure/postgres-lexicon.repository.js";
import { registerLexiconRoutes } from "../src/interfaces/lexicon.routes.js";
import type { RetrievalPrincipal } from "../src/interfaces/retrieval.routes.js";

const readLexiconImportText = (fileName: string, body: Buffer): Promise<string> =>
  readImportText(fileName, body, { errorPrefix: "lexicon_import" });

const url = process.env.TEST_DATABASE_URL;
const schema = `lexicon_ns_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("lexicon namespace isolation", () => {
  let db: Db;
  let service: LexiconService;
  let orgId: number;
  let nsA: number;
  let nsB: number;
  let nsAPublicId: string;
  let nsBPublicId: string;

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
    nsAPublicId = pid();
    nsBPublicId = pid();
    const namespaces = await sql<{ id: string; public_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values (${nsAPublicId}, ${orgId}, 'Alpha'), (${nsBPublicId}, ${orgId}, 'Beta')
      returning id, public_id
    `.execute(db);
    nsA = Number(namespaces.rows.find((row) => row.public_id === nsAPublicId)!.id);
    nsB = Number(namespaces.rows.find((row) => row.public_id === nsBPublicId)!.id);
    service = new LexiconService(new PostgresLexiconRepository(db));
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  it("allows the same word in different namespaces and isolates queries and expansion", async () => {
    const a = await service.create({
      orgId,
      namespaceId: nsA,
      kind: "synonym",
      createdBy: 1,
      word: "汽车",
      childWords: ["轿车"],
    });
    const b = await service.create({
      orgId,
      namespaceId: nsB,
      kind: "synonym",
      createdBy: 1,
      word: "汽车",
      childWords: ["车辆"],
    });
    expect(a.namespaceId).toBe(nsA);
    expect(b.namespaceId).toBe(nsB);

    await expect(
      service.create({
        orgId,
        namespaceId: nsA,
        kind: "synonym",
        createdBy: 1,
        word: "汽车",
      }),
    ).rejects.toMatchObject({ status: 409 });

    expect((await service.list({ orgId, namespaceId: nsA, kind: "synonym", limit: 10, offset: 0 })).map((item) => item.publicId)).toEqual([a.publicId]);
    expect((await service.list({ orgId, namespaceId: nsB, kind: "synonym", limit: 10, offset: 0 })).map((item) => item.publicId)).toEqual([b.publicId]);
    expect(await service.count(orgId, nsA, "synonym")).toBe(1);
    expect(await service.count(orgId, nsB, "synonym")).toBe(1);

    expect(await service.expand({ orgId, namespaceId: nsA, query: "轿车" })).toBe("汽车");
    expect(await service.expand({ orgId, namespaceId: nsA, query: "车辆" })).toBe("车辆");
    expect(await service.expand({ orgId, namespaceId: nsB, query: "车辆" })).toBe("汽车");

    await expect(service.get(orgId, nsA, "synonym", b.publicId)).rejects.toMatchObject({ status: 404 });
    await expect(
      service.update({
        orgId,
        namespaceId: nsA,
        kind: "synonym",
        publicId: b.publicId,
        word: "汽车",
        childWords: [],
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("requires readable namespace context and write permission on routes", async () => {
    const principals = new Map<string, RetrievalPrincipal>([
      ["admin", { kind: "user", userId: 1, orgId }],
      ["viewer", { kind: "user", userId: 2, orgId }],
    ]);
    const app = createServer({
      service: "lexicon-namespace-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    app.register(multipart);
    registerLexiconRoutes(app, {
      service,
      importer: {
        preview: async () => ({ items: [], total: 0 }),
      } as unknown as LexiconImportService,
      readFile: readLexiconImportText,
      authenticator: {
        authenticate: async (request) => {
          if (!principals.has(request.headers.authorization ?? "")) {
            throw new AppError("unauthenticated", 401, "unauthenticated");
          }
        },
        principalOf: (request) => principals.get(request.headers.authorization ?? "")!,
      },
      spaces: {
        resolve: async (_orgId, publicIds) =>
          publicIds.map((publicId) => {
            if (publicId === nsAPublicId) return nsA;
            if (publicId === nsBPublicId) return nsB;
            throw new AppError("not_found", 404, "namespace_not_found");
          }),
        publicIds: async (_orgId, ids) =>
          new Map(ids.map((id) => [id, id === nsA ? nsAPublicId : nsBPublicId])),
      },
      authorizer: {
        require: async (input) => {
          if (input.action === "write" && input.principal.userId !== 1) {
            throw new AppError("permission_denied", 403, "namespace_write_denied");
          }
        },
      },
    });
    const request = async (
      token: string,
      method: "GET" | "POST" | "PATCH" | "DELETE",
      path: string,
      payload?: unknown,
    ) => {
      const response = await app.inject({
        method,
        url: path,
        headers: { authorization: token },
        ...(payload === undefined ? {} : { payload: payload as never }),
      });
      return {
        status: response.statusCode,
        body: response.body === "" ? {} : JSON.parse(response.body),
      };
    };
    try {
      const createdA = await request("admin", "POST", "/v3/lexicon/synonyms", {
        word: "知识库",
        child_words: ["文档库"],
        namespace_id: nsAPublicId,
      });
      expect(createdA.status).toBe(200);
      expect(createdA.body.namespace_id).toBe(nsAPublicId);

      const createdB = await request("admin", "POST", "/v3/lexicon/synonyms", {
        word: "知识库",
        namespace_id: nsBPublicId,
      });
      expect(createdB.status).toBe(200);
      expect(createdB.body.namespace_id).toBe(nsBPublicId);

      const denied = await request("viewer", "POST", "/v3/lexicon/synonyms", {
        word: "车辆",
        namespace_id: nsAPublicId,
      });
      expect(denied.status).toBe(403);

      const deniedPreview = await request(
        "viewer",
        "POST",
        "/v3/lexicon/synonyms/import/preview",
        { text: "知识库 文档库", namespace_id: nsAPublicId },
      );
      expect(deniedPreview.status).toBe(403);

      const deniedBulk = await request("viewer", "POST", "/v3/lexicon/synonyms/bulk", {
        items: [{ word: "车辆" }],
        namespace_id: nsAPublicId,
      });
      expect(deniedBulk.status).toBe(403);

      const listed = await request(
        "viewer",
        "GET",
        `/v3/lexicon/synonyms?namespace_id=${nsAPublicId}`,
      );
      expect(listed.status).toBe(200);
      expect(listed.body.total).toBe(2);
      expect(listed.body.items.map((item: { word: string }) => item.word)).toEqual(
        expect.arrayContaining(["知识库", "汽车"]),
      );

      const missingNamespace = await request("viewer", "GET", "/v3/lexicon/synonyms");
      expect(missingNamespace.status).toBe(400);

      const crossNamespace = await request(
        "viewer",
        "GET",
        `/v3/lexicon/synonyms/${createdB.body.id}?namespace_id=${nsAPublicId}`,
      );
      expect(crossNamespace.status).toBe(404);
    } finally {
      await app.close();
    }
  });
});
