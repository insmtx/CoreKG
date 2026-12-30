import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import { AppError, createServer, type AppServer, type ServerConfig } from "@corekg/framework";
import type { TagService } from "../src/application/tag-service.js";
import type { DocumentService } from "../src/application/document-service.js";
import type { ExcelTableRepository } from "../src/application/ports.js";
import type { QaPairImportService } from "../src/application/qa-pair-import-service.js";
import type { QaPairService } from "../src/application/qa-pair-service.js";
import type { QaPairWithChildren } from "../src/domain/qa-pair.js";
import type { ExcelSheet } from "../src/domain/excel.js";
import type { DocumentPrincipal } from "../src/interfaces/document.routes.js";
import { registerTagRoutes } from "../src/interfaces/tag.routes.js";
import { registerExcelRoutes } from "../src/interfaces/excel.routes.js";
import { registerQaPairRoutes } from "../src/interfaces/qa-pair.routes.js";

const principal: DocumentPrincipal = { kind: "user", userId: 1, orgId: 10 };
const config: ServerConfig = {
  service: "p1-doc-routes-test",
  host: "127.0.0.1",
  port: 0,
  env: "test",
  logLevel: "silent",
};

function newServer(): AppServer {
  return createServer(config);
}

const authenticator = {
  authenticate: async (request: FastifyRequest) => {
    if (request.headers.authorization !== "Bearer tok") {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }
  },
  principalOf: () => principal,
};

const spaces = {
  resolve: async (_orgId: number, publicIds: string[]) =>
    publicIds.map((publicId) => {
      if (publicId !== "ns1") throw new AppError("not_found", 404, "namespace_not_found");
      return 20;
    }),
  publicIds: async () => new Map([[20, "ns1"]]),
};

const allowAuthorizer = { require: async () => {} };

describe("document tags P1 routes", () => {
  function setup(service: Partial<TagService>, documents: Partial<DocumentService>): AppServer {
    const app = newServer();
    registerTagRoutes(app, {
      service: service as TagService,
      documents: documents as DocumentService,
      authenticator,
      authorizer: allowAuthorizer,
      spaces,
    });
    return app;
  }

  it("returns current tags for a document", async () => {
    const app = setup(
      {
        tagsOfDocuments: async () =>
          new Map([[1, [{ id: 5, publicId: "tag1", orgId: 10, namespaceId: 20, groupId: 2, name: "重要", createdAt: new Date() }]]]),
      },
      { getByPublicId: async () => ({ id: 1, namespaceId: 20, publicId: "doc1" }) as never },
    );
    const response = await app.inject({
      method: "GET",
      url: "/v3/documents/doc1/tags",
      headers: { authorization: "Bearer tok" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ tag_ids: ["tag1"] });
    await app.close();
  });

  it("rejects tag PATCH without namespace_id", async () => {
    const app = setup({}, {});
    const group = await app.inject({
      method: "PATCH",
      url: "/v3/tag-groups/g1",
      headers: { authorization: "Bearer tok" },
      payload: { name: "x" },
    });
    expect(group.statusCode).toBe(400);
    const tag = await app.inject({
      method: "PATCH",
      url: "/v3/tags/t1",
      headers: { authorization: "Bearer tok" },
      payload: { name: "x" },
    });
    expect(tag.statusCode).toBe(400);
    await app.close();
  });
});

describe("excel P1 routes", () => {
  const sheet: ExcelSheet = {
    id: 1,
    publicId: "sheet1",
    orgId: 10,
    namespaceId: 20,
    documentId: 3,
    documentVersionId: 4,
    sheetIndex: 0,
    sheetName: "People",
    headerRow: 1,
    totalRows: 2,
    totalColumns: 1,
    columns: [{ sourceName: "name", name: "c1", type: "text" }],
    dataTable: "excel_data_1",
    status: "active",
  };

  function setup(options: { byNamespace?: boolean } = {}): AppServer {
    const app = newServer();
    const sheets = {
      listSheets: async () => [sheet],
      listSheetsByNamespace: async () =>
        options.byNamespace === true
          ? [{ sheet, documentPublicId: "doc1", documentTitle: "people.xlsx" }]
          : [],
    } as unknown as ExcelTableRepository;
    registerExcelRoutes(app, {
      service: {
        getByPublicId: async () => ({ id: 3, namespaceId: 20, publicId: "doc1", title: "people.xlsx" }),
      } as unknown as DocumentService,
      sheets,
      authenticator,
      spaces,
      authorizer: allowAuthorizer,
    });
    return app;
  }

  it("lists sheets across the namespace with document_title", async () => {
    const app = setup({ byNamespace: true });
    const response = await app.inject({
      method: "GET",
      url: "/v3/excel/sheets?namespace_id=ns1",
      headers: { authorization: "Bearer tok" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          id: "sheet1",
          document_id: "doc1",
          document_title: "people.xlsx",
          sheet_index: 0,
          name: "People",
          header_row: 1,
          total_rows: 2,
          total_columns: 1,
          columns: [{ source_name: "name", name: "c1", type: "text" }],
        },
      ],
    });
    await app.close();
  });

  it("includes document_title when listing by document_id", async () => {
    const app = setup();
    const response = await app.inject({
      method: "GET",
      url: "/v3/excel/sheets?document_id=doc1",
      headers: { authorization: "Bearer tok" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items[0].document_title).toBe("people.xlsx");
    await app.close();
  });

  it("rejects requests without document_id or namespace_id", async () => {
    const app = setup();
    const response = await app.inject({
      method: "GET",
      url: "/v3/excel/sheets",
      headers: { authorization: "Bearer tok" },
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });
});

describe("qa pair P1 validation", () => {
  const pair: QaPairWithChildren = {
    id: 1,
    publicId: "qa1",
    orgId: 10,
    namespaceId: 20,
    parentId: null,
    question: "q",
    answer: "a",
    sourceFrom: "manual",
    sourceDocumentPublicId: null,
    sourceSheetPublicId: null,
    sourceRow: null,
    status: "active",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    subQuestions: [],
  };

  function setup(): AppServer {
    const app = newServer();
    const service = {
      get: async () => ({ ...pair }),
      list: async () => ({ items: [], total: 0 }),
      create: async () => pair,
      update: async () => pair,
      setEnabled: async () => 0,
      bulkCreate: async () => 0,
    } as unknown as QaPairService;
    registerQaPairRoutes(app, {
      service,
      importer: {} as QaPairImportService,
      authenticator,
      spaces,
      authorizer: allowAuthorizer,
    });
    return app;
  }

  it("rejects invalid create, bulk, enabled and patch bodies with 400", async () => {
    const app = setup();
    const request = (
      method: "POST" | "PATCH",
      url: string,
      payload: unknown,
    ) =>
      app.inject({
        method,
        url,
        headers: { authorization: "Bearer tok" },
        payload: payload as never,
      });
    expect(
      (await request("POST", "/v3/qa-pairs", { namespace_id: "ns1", question: "", answer: "a" }))
        .statusCode,
    ).toBe(400);
    expect(
      (await request("POST", "/v3/qa-pairs/bulk", { namespace_id: "ns1", items: [] })).statusCode,
    ).toBe(400);
    expect(
      (
        await request("POST", "/v3/qa-pairs/enabled", {
          namespace_id: "ns1",
          ids: [],
          enabled: true,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await request("PATCH", "/v3/qa-pairs/qa1", {
          sub_questions: [{ question: "" }],
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });
});
