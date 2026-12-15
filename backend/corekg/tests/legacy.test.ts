import multipart from "@fastify/multipart";
import { describe, expect, it, vi } from "vitest";
import { AppError, createServer } from "@corekg/framework";
import type { LegacyMappingRepository } from "@corekg/gateway";
import type { ChatService, ChatSession } from "@corekg/chat";
import type {
  Document,
  DocumentService,
  DocumentVersion,
} from "@corekg/document";
import type { RetrievalItem, RetrievalService } from "@corekg/retrieval";
import { registerLegacyRoutes } from "../src/legacy/routes.js";

const ORG = 1;
const SUNSET = "2027-06-30";
const ALL = new Set(["Search", "ListFile", "UploadFile", "CreateChat"]);

class MemoryMappings implements LegacyMappingRepository {
  private readonly rows = new Map<string, { newId: number; orgId: number }>();

  async findLegacyId(legacyType: string, legacyId: string, orgId?: number): Promise<number | undefined> {
    const row = this.rows.get(`${legacyType}:${legacyId}`);
    if (row === undefined || (orgId !== undefined && row.orgId !== orgId)) return undefined;
    return row.newId;
  }

  async findLegacyIdOf(legacyType: string, orgId: number, newId: number): Promise<string | undefined> {
    for (const [key, row] of this.rows) {
      if (key.startsWith(`${legacyType}:`) && row.newId === newId && row.orgId === orgId) {
        return key.slice(legacyType.length + 1);
      }
    }
    return undefined;
  }

  async saveLegacyId(legacyType: string, legacyId: string, newId: number, orgId: number): Promise<void> {
    this.rows.set(`${legacyType}:${legacyId}`, { newId, orgId });
  }
}

const createdAt = new Date("2026-01-01T00:00:00.000Z");

function retrievalItem(): RetrievalItem {
  return {
    passageId: 11,
    passagePublicId: "psg1",
    documentId: 700,
    documentPublicId: "docpub1",
    documentVersionId: 12,
    documentVersionPublicId: "verpub1",
    namespaceId: 5,
    content: "hello",
    contentType: "text",
    createdAt,
    pageStart: 1,
    pageEnd: 1,
    scores: { recall: 0.5, rerank: 0.8, final: 0.9 },
    evidence: [],
  };
}

function documentRow(): Document {
  return {
    id: 700,
    publicId: "docpub1",
    orgId: ORG,
    namespaceId: 5,
    spaceId: 5,
    sourceId: null,
    title: "a.txt",
    mimeType: "text/plain",
    currentVersionId: 12,
    status: "active",
    deletedAt: null,
    createdAt,
  };
}

function session(): ChatSession {
  return {
    id: 55,
    publicId: "chatpub1",
    orgId: ORG,
    userId: 2,
    namespaceIds: [5],
    mode: "forest",
    title: "hi",
    status: "active",
    createdAt,
    updatedAt: createdAt,
  };
}

function makeApp(input: {
  enabled?: Set<string>;
  mappings?: LegacyMappingRepository;
  retrieval?: RetrievalService;
  documents?: DocumentService;
  chat?: ChatService;
  authorize?: () => Promise<void>;
} = {}) {
  const mappings = input.mappings ?? new MemoryMappings();
  const retrieval =
    input.retrieval ??
    ({
      query: vi.fn(async () => ({
        mode: "fast",
        degraded: [],
        tookMs: 1,
        items: [retrievalItem()],
      })),
    } as unknown as RetrievalService);
  const documents =
    input.documents ??
    ({
      list: vi.fn(async () => [documentRow()]),
      create: vi.fn(async () => ({
        document: { ...documentRow(), id: 701, publicId: "newdoc", title: "up.txt" },
        version: { id: 13, publicId: "newver", versionNo: 1 } as DocumentVersion,
        created: true,
      })),
      getById: vi.fn(async () => documentRow()),
    } as unknown as DocumentService);
  const chat =
    input.chat ??
    ({
      createSession: vi.fn(async () => session()),
    } as unknown as ChatService);

  const app = createServer({
    service: "legacy-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  app.register(multipart, { limits: { files: 1, fields: 10 } });
  registerLegacyRoutes(app, {
    enabled: input.enabled ?? ALL,
    sunset: SUNSET,
    retrieval,
    documents,
    chat,
    mappings,
    authenticator: {
      async authenticate(request) {
        if (request.headers.authorization !== "Bearer test-key") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ kind: "user", userId: 2, orgId: ORG }),
    },
    authorizer: { require: input.authorize ?? (async () => undefined) },
  });
  return { app, mappings, retrieval, documents, chat };
}

function post(
  app: ReturnType<typeof createServer>,
  url: string,
  body: unknown,
): Promise<{ statusCode: number; headers: Record<string, unknown>; body: unknown }> {
  return app
    .inject({
      method: "POST",
      url,
      headers: { authorization: "Bearer test-key" },
      payload: body as Record<string, unknown>,
    })
    .then((response) => ({
      statusCode: response.statusCode,
      headers: response.headers,
      body: response.json(),
    }));
}

async function seededMappings(): Promise<MemoryMappings> {
  const mappings = new MemoryMappings();
  await mappings.saveLegacyId("forest", "20001", 5, ORG);
  await mappings.saveLegacyId("file", "30001", 700, ORG);
  return mappings;
}

describe("legacy keapi adapter", () => {
  it("maps Search onto retrieval and returns the old field names", async () => {
    const { app, retrieval } = makeApp({ mappings: await seededMappings() });
    const response = await post(app, "/v3/keapi.Search", {
      request: { forest_ids: [20001], query: "hello" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers.deprecated).toBe("true");
    expect(response.headers.sunset).toBe(SUNSET);
    expect(retrieval.query).toHaveBeenCalledWith(
      expect.objectContaining({ namespaceIds: [5] }),
    );
    expect(response.body).toEqual({
      code: 0,
      message: "",
      response: {
        doc_search_result: [
          {
            forest_file_id: 30001,
            forest_id: 20001,
            file_name: "docpub1",
            created_at: createdAt.toISOString(),
            _score: 0.9,
            highlights: [{ description: "hello", _score: 0.9 }],
          },
        ],
        image_search_result: [],
        video_search_result: [],
      },
    });

    await app.close();
  });

  it("lists files by legacy forest id and maps ids back", async () => {
    const { app, documents } = makeApp({ mappings: await seededMappings() });
    const response = await post(app, "/v3/keapi.ListFile", {
      request: { forest_id: 20001, offset: 0, limit: 20 },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      code: 0,
      message: "",
      response: {
        total: 1,
        offset: 0,
        limit: 20,
        data: [
          {
            forest_file_id: 30001,
            forest_id: 20001,
            is_dir: 0,
            parent_id: 0,
            name: "a.txt",
            size: 0,
            ext: "txt",
            file_status: "active",
            created_at: createdAt.toISOString(),
          },
        ],
      },
    });
    expect(documents.list).toHaveBeenCalledWith(5, { parentId: null, limit: 20 });

    await app.close();
  });

  it("stores UploadFile through DocumentService and mints a legacy id", async () => {
    const mappings = await seededMappings();
    const { app, documents } = makeApp({ mappings });
    const boundary = "----legacy";
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="forest_id"\r\n\r\n20001\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="up.txt"\r\n` +
          `Content-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`,
      ),
    ]);

    const response = await app.inject({
      method: "POST",
      url: "/v3/keapi.UploadFile",
      headers: {
        authorization: "Bearer test-key",
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      code: 0,
      message: "",
      response: { forest_file_id: 701 },
    });
    expect(documents.create).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: ORG, namespaceId: 5, title: "up.txt", parentId: null }),
    );
    expect(await mappings.findLegacyId("file", "701", ORG)).toBe(701);

    await app.close();
  });

  it("creates a chat session for a legacy forest", async () => {
    const { app, chat } = makeApp({ mappings: await seededMappings() });
    const response = await post(app, "/v3/keapi.CreateChat", {
      request: { forest_id: 20001, name: "hi" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      code: 0,
      message: "",
      response: {
        session_id: 55,
        name: "hi",
        forest_file_id: [],
        forest_id: [20001],
        model_name: "",
        created_at: createdAt.toISOString(),
      },
    });
    expect(chat.createSession).toHaveBeenCalledWith({
      orgId: ORG,
      userId: 2,
      namespaceIds: [5],
      mode: "forest",
      title: "hi",
    });

    await app.close();
  });

  it("answers 501 for a disabled entrypoint", async () => {
    const { app } = makeApp({
      enabled: new Set(["Search"]),
      mappings: await seededMappings(),
    });
    const response = await post(app, "/v3/keapi.ListFile", {
      request: { forest_id: 20001 },
    });

    expect(response.statusCode).toBe(501);
    expect(response.body).toEqual({
      code: 501,
      message: "legacy_endpoint_disabled",
      response: null,
    });

    await app.close();
  });

  it("answers 404 for a legacy id with no mapping", async () => {
    const { app } = makeApp();
    const response = await post(app, "/v3/keapi.Search", {
      request: { forest_ids: [999], query: "hello" },
    });

    expect(response.statusCode).toBe(404);
    expect(response.body).toEqual({
      code: 404,
      message: "legacy_mapping_not_found",
      response: null,
    });

    await app.close();
  });

  it("answers 404 for an unlisted keapi endpoint", async () => {
    const { app } = makeApp();
    const response = await post(app, "/v3/keapi.Nope", {});

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("requires a credential", async () => {
    const { app } = makeApp();
    const response = await app.inject({
      method: "POST",
      url: "/v3/keapi.Search",
      payload: { request: { forest_ids: [20001], query: "hello" } },
    });

    expect(response.statusCode).toBe(401);
    await app.close();
  });
});
