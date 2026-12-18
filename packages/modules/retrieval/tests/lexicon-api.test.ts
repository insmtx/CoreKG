import multipart from "@fastify/multipart";
import { describe, expect, it } from "vitest";
import {
  AppError,
  createServer,
  readImportText,
  type ImportModelGateway,
  type NamespacePluginGate,
} from "@corekg/framework";
import { LexiconImportService } from "../src/application/lexicon-import-service.js";
import { LexiconService } from "../src/application/lexicon-service.js";
import type { LexiconRepository } from "../src/application/ports.js";
import { registerLexiconRoutes } from "../src/interfaces/lexicon.routes.js";

const readLexiconImportText = (fileName: string, body: Buffer): Promise<string> =>
  readImportText(fileName, body, { errorPrefix: "lexicon_import" });

const group = {
  id: 1,
  publicId: "Lx1",
  orgId: 7,
  namespaceId: 3,
  kind: "synonym" as const,
  word: "知识库",
  description: "",
  parentId: null,
  createdAt: new Date("2026-01-02T03:04:05.000Z"),
  updatedAt: new Date("2026-01-02T03:04:05.000Z"),
  children: [
    {
      id: 2,
      publicId: "Lx2",
      orgId: 7,
      namespaceId: 3,
      kind: "synonym" as const,
      word: "文档库",
      description: "",
      parentId: 1,
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
      updatedAt: new Date("2026-01-02T03:04:05.000Z"),
    },
  ],
};

interface BulkInput {
  orgId: number;
  namespaceId: number;
  kind: string;
  createdBy: number;
  items: unknown;
}

interface Captured {
  created?: unknown;
  removed?: unknown;
  preview?: { orgId: number; namespaceId: number; text: string };
  previewCalls?: number;
  previewTerms?: { orgId: number; namespaceId: number; text: string };
  previewTermsCalls?: number;
  bulk?: BulkInput;
}

function appWith(
  captured: Captured = {},
  options: {
    gate?: NamespacePluginGate;
    importer?: LexiconImportService;
    authorizer?: { require: () => Promise<void> };
    readFile?: (fileName: string, body: Buffer) => Promise<string>;
  } = {},
) {
  const app = createServer({
    service: "lexicon-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  app.register(multipart);
  registerLexiconRoutes(app, {
    service: {
      list: async () => [group],
      count: async () => 1,
      get: async (
        _orgId: number,
        _namespaceId: number,
        _kind: string,
        publicId: string,
      ) => {
        if (publicId !== group.publicId) {
          throw new AppError("not_found", 404, "lexicon_entry_not_found");
        }
        return group;
      },
      create: async (input: unknown) => {
        captured.created = input;
        return group;
      },
      update: async () => group,
      remove: async (
        _orgId: number,
        _namespaceId: number,
        _kind: string,
        publicId: string,
      ) => {
        captured.removed = publicId;
      },
      bulkCreate: async (input: BulkInput) => {
        captured.bulk = input;
        return 2;
      },
    } as unknown as LexiconService,
    importer:
      options.importer ??
      ({
        preview: async (input: { orgId: number; namespaceId: number; text: string }) => {
          captured.previewCalls = (captured.previewCalls ?? 0) + 1;
          captured.preview = input;
          return {
            items: [
              {
                word: "知识库",
                child_words: ["文档库"],
                status: "ready" as const,
              },
            ],
            total: 1,
          };
        },
        previewTerms: async (input: {
          orgId: number;
          namespaceId: number;
          text: string;
        }) => {
          captured.previewTermsCalls = (captured.previewTermsCalls ?? 0) + 1;
          captured.previewTerms = input;
          return {
            items: [
              {
                word: "RAG",
                description: "检索增强生成",
                status: "ready" as const,
              },
            ],
            total: 1,
          };
        },
      } as unknown as LexiconImportService),
    readFile: options.readFile ?? readLexiconImportText,
    authenticator: {
      authenticate: async (request) => {
        if (request.headers.authorization !== "Bearer good") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ kind: "user", userId: 42, orgId: 7 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) =>
        publicIds.map((publicId) => {
          if (publicId !== "ns1") {
            throw new AppError("not_found", 404, "namespace_not_found");
          }
          return 3;
        }),
      publicIds: async () => new Map([[3, "ns1"]]),
    },
    authorizer: options.authorizer ?? {
      require: async () => {},
    },
    ...(options.gate === undefined ? {} : { gate: options.gate }),
  });
  return app;
}

function multipartForm(
  fields: Record<string, string>,
  file: { name: string; body: string },
) {
  const boundary = "----corekglexiconboundary";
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

function importService(
  gateway: ImportModelGateway,
  active: string[] = [],
): LexiconImportService {
  const base = new LexiconService({} as unknown as LexiconRepository);
  return new LexiconImportService({
    lexicon: {
      normalizeDraft: (input: { word: unknown; childWords?: unknown }) =>
        base.normalizeDraft(input),
      normalizeTerm: (input: { word: unknown; description: unknown }) =>
        base.normalizeTerm(input),
      activeWords: async () => new Set(active),
    } as unknown as LexiconService,
    gateway,
  });
}

describe("lexicon routes", () => {
  it("requires authentication", async () => {
    const app = appWith();
    const response = await app.inject({ method: "GET", url: "/v3/lexicon/synonyms" });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("maps groups to the public shape", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "GET",
      url: "/v3/lexicon/synonyms?word=知&namespace_id=ns1",
      headers: { authorization: "Bearer good" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      total: 1,
      items: [
        {
          id: "Lx1",
          word: "知识库",
          description: "",
          children: [{ id: "Lx2", word: "文档库" }],
          namespace_id: "ns1",
          created_at: "2026-01-02T03:04:05.000Z",
          updated_at: "2026-01-02T03:04:05.000Z",
        },
      ],
    });
    await app.close();
  });

  it("creates inside the caller's namespace and rejects unknown ids", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const created = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms",
      headers: { authorization: "Bearer good" },
      payload: { word: "RAG", description: "检索增强生成", namespace_id: "ns1" },
    });
    expect(created.statusCode).toBe(200);
    expect(captured.created).toMatchObject({
      orgId: 7,
      namespaceId: 3,
      kind: "major",
      createdBy: 42,
      word: "RAG",
      description: "检索增强生成",
    });

    const missing = await app.inject({
      method: "GET",
      url: "/v3/lexicon/synonyms/nope?namespace_id=ns1",
      headers: { authorization: "Bearer good" },
    });
    expect(missing.statusCode).toBe(404);

    const invalid = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms",
      headers: { authorization: "Bearer good" },
      payload: { word: "", namespace_id: "ns1" },
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });

  it("rejects a missing namespace context", async () => {
    const app = appWith();
    const response = await app.inject({
      method: "GET",
      url: "/v3/lexicon/synonyms",
      headers: { authorization: "Bearer good" },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it("deletes by public id", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const response = await app.inject({
      method: "DELETE",
      url: `/v3/lexicon/synonyms/${group.publicId}?namespace_id=ns1`,
      headers: { authorization: "Bearer good" },
    });
    expect(response.statusCode).toBe(204);
    expect(captured.removed).toBe(group.publicId);
    await app.close();
  });

  it("previews pasted text through the importer", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "知识库 文档库" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ word: "知识库", child_words: ["文档库"], status: "ready" }],
      total: 1,
    });
    expect(captured.preview).toEqual({
      orgId: 7,
      namespaceId: 3,
      text: "知识库 文档库",
    });
    await app.close();
  });

  it("previews multipart CSV uploads as tab-separated text", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "words.csv", body: "word,child\n知识库,文档库\n" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(200);
    expect(captured.preview?.text).toContain("知识库\t文档库");
    await app.close();
  });

  it("rejects multipart uploads over 1MB before invoking the importer", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "big.txt", body: "a".repeat(1024 * 1024 + 1) },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "lexicon_import_file_too_large" });
    expect(captured.previewCalls ?? 0).toBe(0);
    await app.close();
  });

  it("rejects unauthenticated preview requests", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      payload: { namespace_id: "ns1", text: "知识库" },
    });
    expect(response.statusCode).toBe(401);
    expect(captured.previewCalls ?? 0).toBe(0);
    await app.close();
  });

  it("rejects unauthenticated multipart uploads", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "words.csv", body: "word,child\n知识库,文档库\n" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      headers: form.headers,
      payload: form.payload,
    });
    expect(response.statusCode).toBe(401);
    expect(captured.previewCalls ?? 0).toBe(0);
    await app.close();
  });

  it("blocks multipart uploads when the plugin is disabled", async () => {
    const captured: Captured = {};
    const disabledGate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async (_namespaceId, key) => {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      },
    };
    const app = appWith(captured, { gate: disabledGate });
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "words.csv", body: "word,child\n知识库,文档库\n" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:retrieval.lexicon",
    });
    expect(captured.previewCalls ?? 0).toBe(0);
    await app.close();
  });

  it("blocks preview and bulk writes when the plugin is disabled", async () => {
    const captured: Captured = {};
    const disabledGate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async (_namespaceId, key) => {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      },
    };
    const app = appWith(captured, { gate: disabledGate });
    const preview = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "知识库 文档库" },
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:retrieval.lexicon",
    });
    const bulk = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/bulk",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", items: [{ word: "知识库" }] },
    });
    expect(bulk.statusCode).toBe(409);
    expect(captured.previewCalls ?? 0).toBe(0);
    expect(captured.bulk).toBeUndefined();
    await app.close();
  });

  it("creates synonyms in bulk and rejects empty items", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/bulk",
      headers: { authorization: "Bearer good" },
      payload: {
        namespace_id: "ns1",
        items: [
          { word: "知识库", child_words: ["文档库"] },
          { word: "税" },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ created: 2 });
    expect(captured.bulk).toMatchObject({
      orgId: 7,
      namespaceId: 3,
      kind: "synonym",
      createdBy: 42,
    });
    expect(captured.bulk?.items).toEqual([
      { word: "知识库", childWords: ["文档库"] },
      { word: "税" },
    ]);

    const empty = await app.inject({
      method: "POST",
      url: "/v3/lexicon/synonyms/bulk",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", items: [] },
    });
    expect(empty.statusCode).toBe(400);
    await app.close();
  });

  it("previews pasted term text through the importer", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "RAG 检索增强生成" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ word: "RAG", description: "检索增强生成", status: "ready" }],
      total: 1,
    });
    expect(captured.previewTerms).toEqual({
      orgId: 7,
      namespaceId: 3,
      text: "RAG 检索增强生成",
    });
    await app.close();
  });

  it("previews multipart term uploads as tab-separated text", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "terms.csv", body: "word,description\nRAG,检索增强生成\n" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(200);
    expect(captured.previewTerms?.text).toContain("RAG\t检索增强生成");
    await app.close();
  });

  it("rejects multipart term uploads over 1MB before invoking the importer", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "big.txt", body: "a".repeat(1024 * 1024 + 1) },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "lexicon_import_file_too_large" });
    expect(captured.previewTermsCalls ?? 0).toBe(0);
    await app.close();
  });

  it("creates terms in bulk with kind major and rejects missing descriptions", async () => {
    const captured: Captured = {};
    const app = appWith(captured);
    const response = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/bulk",
      headers: { authorization: "Bearer good" },
      payload: {
        namespace_id: "ns1",
        items: [
          { word: "RAG", description: "检索增强生成" },
          { word: "LLM", description: "大语言模型" },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ created: 2 });
    expect(captured.bulk).toMatchObject({
      orgId: 7,
      namespaceId: 3,
      kind: "major",
      createdBy: 42,
    });
    expect(captured.bulk?.items).toEqual([
      { word: "RAG", description: "检索增强生成" },
      { word: "LLM", description: "大语言模型" },
    ]);

    const invalid = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/bulk",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", items: [{ word: "RAG" }] },
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });

  it("does not call the model gateway for term import when the plugin is disabled", async () => {
    let gatewayCalls = 0;
    const gateway: ImportModelGateway = {
      chat: async () => {
        gatewayCalls += 1;
        return { content: "[]" };
      },
    };
    const disabledGate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async (_namespaceId, key) => {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      },
    };
    const app = appWith(
      {},
      { gate: disabledGate, importer: importService(gateway) },
    );
    const preview = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "RAG 检索增强生成" },
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:retrieval.lexicon",
    });
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "terms.csv", body: "word,description\nRAG,检索增强生成\n" },
    );
    const multipartPreview = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(multipartPreview.statusCode).toBe(409);
    const bulk = await app.inject({
      method: "POST",
      url: "/v3/lexicon/terms/bulk",
      headers: { authorization: "Bearer good" },
      payload: {
        namespace_id: "ns1",
        items: [{ word: "RAG", description: "检索增强生成" }],
      },
    });
    expect(bulk.statusCode).toBe(409);
    expect(gatewayCalls).toBe(0);
    await app.close();
  });

  it("rejects synonym and term previews without write permission before reading files or extracting", async () => {
    let readFileCalls = 0;
    let importerCalls = 0;
    let gatewayCalls = 0;
    const gateway: ImportModelGateway = {
      chat: async () => {
        gatewayCalls += 1;
        return { content: "[]" };
      },
    };
    const realImporter = importService(gateway);
    const importer = {
      preview: async (input: Parameters<LexiconImportService["preview"]>[0]) => {
        importerCalls += 1;
        return realImporter.preview(input);
      },
      previewTerms: async (input: Parameters<LexiconImportService["previewTerms"]>[0]) => {
        importerCalls += 1;
        return realImporter.previewTerms(input);
      },
    } as unknown as LexiconImportService;
    const app = appWith(
      {},
      {
        importer,
        authorizer: {
          require: async () => {
            throw new AppError("forbidden", 403, "denied");
          },
        },
        readFile: async () => {
          readFileCalls += 1;
          return "word,description\nRAG,检索增强生成\n";
        },
      },
    );
    for (const [path, body, fileName] of [
      ["/v3/lexicon/synonyms/import/preview", "知识库 文档库", "synonyms.csv"],
      ["/v3/lexicon/terms/import/preview", "RAG 检索增强生成", "terms.csv"],
    ] as const) {
      const text = await app.inject({
        method: "POST",
        url: path,
        headers: { authorization: "Bearer good" },
        payload: { namespace_id: "ns1", text: body },
      });
      expect(text.statusCode).toBe(403);

      const form = multipartForm(
        { namespace_id: "ns1" },
        { name: fileName, body: "word,description\nRAG,检索增强生成\n" },
      );
      const multipart = await app.inject({
        method: "POST",
        url: path,
        headers: { authorization: "Bearer good", ...form.headers },
        payload: form.payload,
      });
      expect(multipart.statusCode).toBe(403);
    }
    expect(readFileCalls).toBe(0);
    expect(importerCalls).toBe(0);
    expect(gatewayCalls).toBe(0);
    await app.close();
  });
});

describe("LexiconImportService.preview", () => {
  it("parses markdown JSON and marks ready, duplicate and invalid entries", async () => {
    const calls: Array<Parameters<ImportModelGateway["chat"]>[0]> = [];
    const gateway: ImportModelGateway = {
      chat: async (input) => {
        calls.push(input);
        return {
          content:
            "```json\n" +
            JSON.stringify([
              { word: "知识库", child_words: ["", "文档库"] },
              { word: "税", child_words: ["tax"] },
              { word: "坏", child_words: ["坏"] },
              { word: "知识库", child_words: [] },
            ]) +
            "\n```",
        };
      },
    };
    const service = importService(gateway, ["税"]);
    const result = await service.preview({
      orgId: 7,
      namespaceId: 3,
      text: "知识库 税",
    });
    expect(result).toEqual({
      items: [
        { word: "知识库", child_words: ["文档库"], status: "ready" },
        { word: "税", child_words: ["tax"], status: "duplicate" },
        {
          word: "坏",
          child_words: ["坏"],
          status: "invalid",
          reason: "lexicon_child_equals_parent",
        },
        { word: "知识库", child_words: [], status: "duplicate" },
      ],
      total: 4,
    });
    expect(calls[0]).toMatchObject({
      orgId: 7,
      scene: "qa",
      temperature: 0,
      maxTokens: 4000,
    });
  });

  it("marks a group duplicate when a child collides with an active word", async () => {
    const gateway: ImportModelGateway = {
      chat: async () => ({
        content: JSON.stringify([{ word: "税", child_words: ["Tax"] }]),
      }),
    };
    const service = importService(gateway, ["tax"]);
    const result = await service.preview({
      orgId: 7,
      namespaceId: 3,
      text: "税 Tax",
    });
    expect(result.items).toEqual([
      { word: "税", child_words: ["Tax"], status: "duplicate" },
    ]);
  });

  it("marks a later group duplicate when it shares a child with an earlier ready group", async () => {
    const gateway: ImportModelGateway = {
      chat: async () => ({
        content: JSON.stringify([
          { word: "税", child_words: ["levy"] },
          { word: "费", child_words: ["Levy"] },
        ]),
      }),
    };
    const service = importService(gateway);
    const result = await service.preview({
      orgId: 7,
      namespaceId: 3,
      text: "税 费",
    });
    expect(result.items).toEqual([
      { word: "税", child_words: ["levy"], status: "ready" },
      { word: "费", child_words: ["Levy"], status: "duplicate" },
    ]);
  });

  it("dedupes case-insensitive children within a group and does not reserve words from duplicate groups", async () => {
    const gateway: ImportModelGateway = {
      chat: async () => ({
        content: JSON.stringify([
          { word: "税", child_words: ["tax", "Tax"] },
          { word: "费", child_words: ["rate"] },
        ]),
      }),
    };
    const service = importService(gateway);
    expect(
      (await service.preview({ orgId: 7, namespaceId: 3, text: "税 费" })).items,
    ).toEqual([
      { word: "税", child_words: ["tax"], status: "ready" },
      { word: "费", child_words: ["rate"], status: "ready" },
    ]);

    const collidingGateway: ImportModelGateway = {
      chat: async () => ({
        content: JSON.stringify([
          { word: "税", child_words: ["levy"] },
          { word: "费", child_words: ["levy"] },
        ]),
      }),
    };
    const colliding = importService(collidingGateway, ["税"]);
    expect(
      (await colliding.preview({ orgId: 7, namespaceId: 3, text: "税 费" })).items,
    ).toEqual([
      { word: "税", child_words: ["levy"], status: "duplicate" },
      { word: "费", child_words: ["levy"], status: "ready" },
    ]);
  });

  it("rejects an empty extraction result", async () => {
    const gateway: ImportModelGateway = {
      chat: async () => ({ content: "```json\n[]\n```" }),
    };
    const service = importService(gateway);
    await expect(
      service.preview({ orgId: 7, namespaceId: 3, text: "nothing" }),
    ).rejects.toMatchObject({
      status: 400,
      message: "lexicon_import_empty",
    });
  });

  it("propagates model gateway errors unchanged", async () => {
    const error = new AppError("model_not_configured", 503, "model_not_configured");
    const gateway: ImportModelGateway = {
      chat: async () => {
        throw error;
      },
    };
    const service = importService(gateway);
    await expect(
      service.preview({ orgId: 7, namespaceId: 3, text: "知识库" }),
    ).rejects.toBe(error);
  });
});
