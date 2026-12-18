import { randomBytes } from "node:crypto";
import multipart from "@fastify/multipart";
import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import {
  AppError,
  createServer,
  readImportText,
  type ImportModelGateway,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { DocumentService } from "../src/application/document-service.js";
import { TagImportService } from "../src/application/tag-import-service.js";
import type { TagService } from "../src/application/tag-service.js";
import { normalizeTagName, type Tag, type TagGroup } from "../src/domain/tag.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";
import { registerTagRoutes } from "../src/interfaces/tag.routes.js";

const errorOf = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

const group = (id: number, name: string): TagGroup => ({
  id,
  publicId: `g${id}`,
  orgId: 7,
  namespaceId: 3,
  name,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
});

const tag = (id: number, groupId: number, name: string): Tag => ({
  id,
  publicId: `t${id}`,
  orgId: 7,
  namespaceId: 3,
  groupId,
  name,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
});

describe("normalizeTagName", () => {
  it("trims names and enforces 1..64 characters", () => {
    expect(normalizeTagName("  标签  ")).toBe("标签");
    expect(normalizeTagName("a".repeat(64))).toBe("a".repeat(64));
    expect(errorOf(() => normalizeTagName("   "))).toMatchObject({
      code: "invalid_argument",
      status: 400,
      message: "tag_name_invalid",
    });
    expect(errorOf(() => normalizeTagName("a".repeat(65)))).toMatchObject({
      status: 400,
      message: "tag_name_invalid",
    });
  });
});

describe("TagImportService.preview", () => {
  const importService = (
    gateway: ImportModelGateway,
    catalog: { groups: TagGroup[]; tags: Tag[] } = { groups: [], tags: [] },
    catalogCalls: Array<{ orgId: number; namespaceId: number }> = [],
  ): TagImportService =>
    new TagImportService({
      tags: {
        activeCatalog: async (orgId: number, namespaceId: number) => {
          catalogCalls.push({ orgId, namespaceId });
          return catalog;
        },
      } as Pick<TagService, "activeCatalog">,
      gateway,
    });

  it("marks ready, duplicate and invalid items case-insensitively", async () => {
    const gatewayCalls: Array<Parameters<ImportModelGateway["chat"]>[0]> = [];
    const gateway: ImportModelGateway = {
      chat: async (input) => {
        gatewayCalls.push(input);
        return {
          content:
            "```json\n" +
            JSON.stringify([
              { group: "Tech", name: "检索" },
              { group: "tech", name: "rag" },
              { group: "新组", name: "Tag" },
              { group: "新组", name: "tag" },
              { group: "其他组", name: "Tag" },
              { group: "  ", name: "有效" },
              { group: "新组", name: "x".repeat(65) },
            ]) +
            "\n```",
        };
      },
    };
    const catalogCalls: Array<{ orgId: number; namespaceId: number }> = [];
    const service = importService(
      gateway,
      {
        groups: [group(1, "Tech")],
        tags: [tag(1, 1, "RAG")],
      },
      catalogCalls,
    );
    const result = await service.preview({
      orgId: 7,
      namespaceId: 3,
      text: "Tech 检索",
    });
    expect(result).toEqual({
      items: [
        { group: "Tech", name: "检索", status: "ready" },
        { group: "tech", name: "rag", status: "duplicate" },
        { group: "新组", name: "Tag", status: "ready" },
        { group: "新组", name: "tag", status: "duplicate" },
        { group: "其他组", name: "Tag", status: "ready" },
        {
          group: "  ",
          name: "有效",
          status: "invalid",
          reason: "tag_name_invalid",
        },
        {
          group: "新组",
          name: "x".repeat(65),
          status: "invalid",
          reason: "tag_name_invalid",
        },
      ],
      total: 7,
    });
    expect(result.items[3]).not.toHaveProperty("reason");
    expect(catalogCalls).toEqual([{ orgId: 7, namespaceId: 3 }]);
    expect(gatewayCalls[0]).toMatchObject({
      orgId: 7,
      scene: "qa",
      temperature: 0,
      maxTokens: 4000,
    });
    expect(gatewayCalls[0]?.messages[0]?.content.startsWith("你是标签抽取助手")).toBe(true);
    expect(gatewayCalls[0]?.messages[0]?.content).toContain(
      '[{"group":"分类","name":"标签"}]',
    );
    expect(gatewayCalls[0]?.messages[1]?.content).toBe("Tech 检索");
  });

  it("rejects malformed extraction output", async () => {
    const malformed = [
      "not json",
      '{"group":"技术","name":"检索"}',
      "[1]",
      '[{"group":1,"name":"检索"}]',
      '[{"group":"技术","name":2}]',
      JSON.stringify(
        Array.from({ length: 201 }, (_, index) => ({
          group: "技术",
          name: `t${index}`,
        })),
      ),
    ];
    for (const content of malformed) {
      const service = importService({ chat: async () => ({ content }) });
      await expect(
        service.preview({ orgId: 7, namespaceId: 3, text: "技术 检索" }),
      ).rejects.toMatchObject({
        code: "invalid_argument",
        status: 400,
        message: "tag_import_extract_invalid",
      });
    }
  });

  it("rejects an empty extraction result", async () => {
    const service = importService({
      chat: async () => ({ content: "```json\n[]\n```" }),
    });
    await expect(
      service.preview({ orgId: 7, namespaceId: 3, text: "nothing" }),
    ).rejects.toMatchObject({
      status: 400,
      message: "tag_import_empty",
    });
  });

  it("propagates model gateway errors unchanged", async () => {
    const error = new AppError("model_not_configured", 503, "model_not_configured", {
      scene: "qa",
    });
    const service = importService({
      chat: async () => {
        throw error;
      },
    });
    await expect(
      service.preview({ orgId: 7, namespaceId: 3, text: "技术 检索" }),
    ).rejects.toBe(error);
  });
});

const principal: DocumentPrincipal = { kind: "user", userId: 42, orgId: 7 };

const authenticator = {
  authenticate: async (request: FastifyRequest) => {
    if (request.headers.authorization !== "Bearer good") {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
  },
  principalOf: (): DocumentPrincipal => principal,
};

const spaces = {
  resolve: async (_orgId: number, publicIds: string[]) =>
    publicIds.map((publicId) => {
      if (publicId !== "ns1") {
        throw new AppError("not_found", 404, "namespace_not_found");
      }
      return 3;
    }),
  publicIds: async () => new Map([[3, "ns1"]]),
};

const allowAuthorizer = { require: async () => undefined };

function multipartForm(
  fields: Record<string, string>,
  file?: { name: string; body: string },
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----corekg${randomBytes(6).toString("hex")}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  if (file !== undefined) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\n` +
          `Content-Type: text/csv\r\n\r\n${file.body}\r\n`,
      ),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(chunks),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

interface RouteCaptured {
  preview?: { orgId: number; namespaceId: number; text: string };
  previewCalls: number;
  bulk?: {
    orgId: number;
    namespaceId: number;
    createdBy: number;
    items: Array<{ group: unknown; name: unknown }>;
  };
  readFileCalls: number;
}

function routeApp(
  options: {
    gate?: NamespacePluginGate;
    authorizer?: { require: () => Promise<void> };
  } = {},
) {
  const captured: RouteCaptured = { previewCalls: 0, readFileCalls: 0 };
  const app = createServer({
    service: "tag-import-route-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  app.register(multipart);
  registerTagRoutes(app, {
    service: {
      bulkCreate: async (input: NonNullable<RouteCaptured["bulk"]>) => {
        captured.bulk = input;
        return 2;
      },
    } as unknown as TagService,
    documents: {} as DocumentService,
    importer: {
      preview: async (input: { orgId: number; namespaceId: number; text: string }) => {
        captured.previewCalls += 1;
        captured.preview = input;
        return {
          items: [{ group: "技术", name: "检索", status: "ready" as const }],
          total: 1,
        };
      },
    } as unknown as TagImportService,
    readFile: async (fileName: string, body: Buffer) => {
      captured.readFileCalls += 1;
      return readImportText(fileName, body, { errorPrefix: "tag_import" });
    },
    authenticator,
    spaces,
    authorizer: options.authorizer ?? allowAuthorizer,
    ...(options.gate === undefined ? {} : { gate: options.gate }),
  });
  return { app, captured };
}

describe("tag import routes", () => {
  it("previews pasted text and creates tags in bulk", async () => {
    const { app, captured } = routeApp();
    const preview = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "技术 检索" },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toEqual({
      items: [{ group: "技术", name: "检索", status: "ready" }],
      total: 1,
    });
    expect(captured.preview).toEqual({
      orgId: 7,
      namespaceId: 3,
      text: "技术 检索",
    });

    const bulk = await app.inject({
      method: "POST",
      url: "/v3/tags/bulk",
      headers: { authorization: "Bearer good" },
      payload: {
        namespace_id: "ns1",
        items: [
          { group: "技术", name: "检索" },
          { group: "技术", name: "RAG" },
        ],
      },
    });
    expect(bulk.statusCode).toBe(200);
    expect(bulk.json()).toEqual({ created: 2 });
    expect(captured.bulk).toEqual({
      orgId: 7,
      namespaceId: 3,
      createdBy: 42,
      items: [
        { group: "技术", name: "检索" },
        { group: "技术", name: "RAG" },
      ],
    });

    const empty = await app.inject({
      method: "POST",
      url: "/v3/tags/bulk",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", items: [] },
    });
    expect(empty.statusCode).toBe(400);
    await app.close();
  });

  it("previews multipart CSV uploads as tab-separated text", async () => {
    const { app, captured } = routeApp();
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "tags.csv", body: "group,name\n技术,检索\n" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(200);
    expect(captured.preview?.text).toContain("group\tname");
    expect(captured.preview?.text).toContain("技术\t检索");
    expect(captured.readFileCalls).toBe(1);
    await app.close();
  });

  it("rejects multipart uploads without a file", async () => {
    const { app, captured } = routeApp();
    const form = multipartForm({ namespace_id: "ns1" });
    const response = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "file_required" });
    expect(captured.previewCalls).toBe(0);
    expect(captured.readFileCalls).toBe(0);
    await app.close();
  });

  it("rejects multipart uploads over 1MB before reading or invoking the importer", async () => {
    const { app, captured } = routeApp();
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "big.txt", body: "a".repeat(1024 * 1024 + 1) },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "tag_import_file_too_large" });
    expect(captured.previewCalls).toBe(0);
    expect(captured.readFileCalls).toBe(0);
    await app.close();
  });

  it("checks authentication and plugin gating before reading the file or calling the model", async () => {
    const disabledGate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async (_namespaceId, key) => {
        throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
      },
    };
    const { app, captured } = routeApp({ gate: disabledGate });
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "tags.csv", body: "group,name\n技术,检索\n" },
    );
    const unauthenticated = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: form.headers,
      payload: form.payload,
    });
    expect(unauthenticated.statusCode).toBe(401);
    expect(captured.readFileCalls).toBe(0);
    expect(captured.previewCalls).toBe(0);

    const blocked = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:document.tags",
    });
    expect(captured.readFileCalls).toBe(0);
    expect(captured.previewCalls).toBe(0);
    await app.close();
  });

  it("rejects previews without write permission before reading files or calling the importer", async () => {
    const denyAuthorizer = {
      require: async () => {
        throw new AppError("forbidden", 403, "denied");
      },
    };
    const { app, captured } = routeApp({ authorizer: denyAuthorizer });
    const text = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "技术 检索" },
    });
    expect(text.statusCode).toBe(403);
    expect(captured.previewCalls).toBe(0);

    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "tags.csv", body: "group,name\n技术,检索\n" },
    );
    const multipart = await app.inject({
      method: "POST",
      url: "/v3/tags/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(multipart.statusCode).toBe(403);
    expect(captured.readFileCalls).toBe(0);
    expect(captured.previewCalls).toBe(0);
    await app.close();
  });
});
