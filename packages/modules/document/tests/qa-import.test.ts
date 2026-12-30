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
import { QaPairImportService } from "../src/application/qa-pair-import-service.js";
import type { QaPairService } from "../src/application/qa-pair-service.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";
import { registerQaPairRoutes } from "../src/interfaces/qa-pair.routes.js";

describe("QaPairImportService.preview", () => {
  const importService = (
    gateway: ImportModelGateway,
    existing: string[] = [],
    listCalls: Array<{ orgId: number; namespaceId: number }> = [],
  ): QaPairImportService =>
    new QaPairImportService({
      qa: {
        mainQuestions: async (orgId: number, namespaceId: number) => {
          listCalls.push({ orgId, namespaceId });
          return existing;
        },
      } as Pick<QaPairService, "mainQuestions">,
      gateway,
    });

  it("marks ready, duplicate and invalid items", async () => {
    const gatewayCalls: Array<Parameters<ImportModelGateway["chat"]>[0]> = [];
    const gateway: ImportModelGateway = {
      chat: async (input) => {
        gatewayCalls.push(input);
        return {
          content:
            "```json\n" +
            JSON.stringify([
              { question: "How to reset?", answer: "Use the link." },
              { question: "New question?", answer: "  New answer  " },
              { question: "new   QUESTION?", answer: "Again" },
              { question: "   ", answer: "A" },
              { question: "q".repeat(4001), answer: "A" },
              { question: "Valid?", answer: "   " },
              { question: "Valid too?", answer: "a".repeat(200_001) },
            ]) +
            "\n```",
        };
      },
    };
    const listCalls: Array<{ orgId: number; namespaceId: number }> = [];
    const service = importService(gateway, ["how   to RESET?"], listCalls);
    const result = await service.preview({
      orgId: 7,
      namespaceId: 3,
      text: "Some document",
    });
    expect(result).toEqual({
      items: [
        { question: "How to reset?", answer: "Use the link.", status: "duplicate" },
        { question: "New question?", answer: "New answer", status: "ready" },
        { question: "new   QUESTION?", answer: "Again", status: "duplicate" },
        { question: "   ", answer: "A", status: "invalid", reason: "question_required" },
        {
          question: "q".repeat(4001),
          answer: "A",
          status: "invalid",
          reason: "question_too_long",
        },
        { question: "Valid?", answer: "   ", status: "invalid", reason: "answer_required" },
        {
          question: "Valid too?",
          answer: "a".repeat(200_001),
          status: "invalid",
          reason: "answer_too_long",
        },
      ],
      total: 7,
    });
    expect(result.items[1]).not.toHaveProperty("reason");
    expect(listCalls).toEqual([{ orgId: 7, namespaceId: 3 }]);
    expect(gatewayCalls[0]).toMatchObject({
      orgId: 7,
      scene: "qa",
      temperature: 0,
      maxTokens: 4000,
    });
    expect(gatewayCalls[0]?.messages[0]?.content.startsWith("你是问答对抽取助手")).toBe(true);
    expect(gatewayCalls[0]?.messages[0]?.content).toContain(
      '[{"question":"问题","answer":"答案"}]',
    );
    expect(gatewayCalls[0]?.messages[0]?.content).toContain("子问题");
    expect(gatewayCalls[0]?.messages[1]?.content).toBe("Some document");
  });

  it("rejects malformed extraction output", async () => {
    const malformed = [
      "not json",
      '{"question":"q","answer":"a"}',
      "[1]",
      '[{"question":1,"answer":"a"}]',
      '[{"question":"q","answer":2}]',
      JSON.stringify(
        Array.from({ length: 201 }, (_, index) => ({
          question: `q${index}`,
          answer: "a",
        })),
      ),
    ];
    for (const content of malformed) {
      const service = importService({ chat: async () => ({ content }) });
      await expect(
        service.preview({ orgId: 7, namespaceId: 3, text: "text" }),
      ).rejects.toMatchObject({
        code: "invalid_argument",
        status: 400,
        message: "qa_import_extract_invalid",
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
      message: "qa_import_empty",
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
      service.preview({ orgId: 7, namespaceId: 3, text: "text" }),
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
          `Content-Type: text/plain\r\n\r\n${file.body}\r\n`,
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
  readFileCalls: number;
}

function routeApp(
  options: {
    gate?: NamespacePluginGate;
    authorizer?: { require: () => Promise<void> };
    resolveFileSource?: (input: {
      orgId: number;
      namespaceId: number;
      fileName: string;
      sheetName: string;
      sheetIndex: number;
    }) => Promise<{ documentPublicId: string; sheetPublicId?: string } | undefined>;
  } = {},
) {
  const captured: RouteCaptured = { previewCalls: 0, readFileCalls: 0 };
  const app = createServer({
    service: "qa-import-route-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  app.register(multipart);
  registerQaPairRoutes(app, {
    service: {} as QaPairService,
    importer: {
      preview: async (input: { orgId: number; namespaceId: number; text: string }) => {
        captured.previewCalls += 1;
        captured.preview = input;
        return {
          items: [
            { question: "Q", answer: "A", status: "ready" as const },
          ],
          total: 1,
        };
      },
    } as unknown as QaPairImportService,
    readFile: async (fileName: string, body: Buffer) => {
      captured.readFileCalls += 1;
      return readImportText(fileName, body, { errorPrefix: "qa_import" });
    },
    authenticator,
    spaces,
    authorizer: options.authorizer ?? allowAuthorizer,
    ...(options.gate === undefined ? {} : { gate: options.gate }),
    ...(options.resolveFileSource === undefined
      ? {}
      : { resolveFileSource: options.resolveFileSource }),
  });
  return { app, captured };
}

describe("qa import routes", () => {
  it("previews pasted text", async () => {
    const { app, captured } = routeApp();
    const response = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "How to reset?" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [{ question: "Q", answer: "A", status: "ready" }],
      total: 1,
    });
    expect(captured.preview).toEqual({
      orgId: 7,
      namespaceId: 3,
      text: "How to reset?",
    });
    await app.close();
  });

  it("previews multipart text uploads", async () => {
    const { app, captured } = routeApp();
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "qa.txt", body: "How to reset?" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(200);
    expect(captured.preview?.text).toBe("How to reset?");
    expect(captured.readFileCalls).toBe(1);
    await app.close();
  });

  it("rejects multipart uploads without a file", async () => {
    const { app, captured } = routeApp();
    const form = multipartForm({ namespace_id: "ns1" });
    const response = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import/preview",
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
      url: "/v3/qa-pairs/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ message: "qa_import_file_too_large" });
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
      { name: "qa.txt", body: "How to reset?" },
    );
    const unauthenticated = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import/preview",
      headers: form.headers,
      payload: form.payload,
    });
    expect(unauthenticated.statusCode).toBe(401);
    expect(captured.readFileCalls).toBe(0);
    expect(captured.previewCalls).toBe(0);

    const blocked = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:document.qa",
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
      url: "/v3/qa-pairs/import/preview",
      headers: { authorization: "Bearer good" },
      payload: { namespace_id: "ns1", text: "How to reset?" },
    });
    expect(text.statusCode).toBe(403);
    expect(captured.previewCalls).toBe(0);

    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "qa.txt", body: "How to reset?" },
    );
    const multipart = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import/preview",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(multipart.statusCode).toBe(403);
    expect(captured.readFileCalls).toBe(0);
    expect(captured.previewCalls).toBe(0);
    await app.close();
  });

  it("returns source document, sheet and row for workbook imports", async () => {
    const { app } = routeApp({
      resolveFileSource: async () => ({
        documentPublicId: "doc32",
        sheetPublicId: "sheet128",
      }),
    });
    const form = multipartForm(
      { namespace_id: "ns1" },
      { name: "qa.csv", body: "question,answer\nWhat is the SLA?,24 hours\n" },
    );
    const response = await app.inject({
      method: "POST",
      url: "/v3/qa-pairs/import",
      headers: { authorization: "Bearer good", ...form.headers },
      payload: form.payload,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          question: "What is the SLA?",
          answer: "24 hours",
          source_document_public_id: "doc32",
          source_sheet_public_id: "sheet128",
          source_row: 2,
        },
      ],
      total: 1,
    });
    await app.close();
  });
});
