import type { AclAction, ResourceType } from "@corekg/shared";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { DocumentService } from "../application/document-service.js";
import type { ExcelTableRepository } from "../application/ports.js";
import type { ExcelColumn, ExcelSheet } from "../domain/excel.js";
import type {
  AuthorizerLike,
  DocumentAuthenticator,
  SpaceDirectoryLike,
} from "./document.routes.js";

export interface ExcelRouteDeps {
  service: DocumentService;
  sheets: ExcelTableRepository;
  authenticator: DocumentAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError =>
  new AppError("excel_sheet_not_found", 404, "excel_sheet_not_found");

export function registerExcelRoutes(app: AppServer, deps: ExcelRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const authorize = async (
    request: FastifyRequest,
    action: AclAction,
    resourceType: ResourceType,
    resourceId: number,
    namespaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType,
      resourceId,
      namespaceId,
    });
  };

  app.get("/v3/excel/sheets", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const documentId = stringField(query, "document_id");
    const namespaceId = stringField(query, "namespace_id");
    if (documentId !== undefined && documentId !== "") {
      const document = await deps.service.getByPublicId(principal.orgId, documentId);
      await authorize(request, "read", "document", document.id, document.namespaceId);
      const sheets = await deps.sheets.listSheets(document.id);
      return {
        items: sheets.map((sheet) => sheetDto(sheet, document.publicId, document.title)),
      };
    }
    if (namespaceId !== undefined && namespaceId !== "") {
      const [resolved] = await deps.spaces.resolve(principal.orgId, [namespaceId]);
      if (resolved === undefined) {
        throw new AppError("not_found", 404, "namespace_not_found");
      }
      await authorize(request, "read", "space", resolved, resolved);
      const rows = await deps.sheets.listSheetsByNamespace(principal.orgId, resolved);
      return {
        items: rows.map((row) =>
          sheetDto(row.sheet, row.documentPublicId, row.documentTitle),
        ),
      };
    }
    throw invalid("document_id_or_namespace_id_required");
  });

  app.get("/v3/excel/sheets/:id/rows", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const sheet = await deps.sheets.findSheet(principal.orgId, id);
    if (sheet === undefined) {
      throw notFound();
    }
    await authorize(request, "read", "document", sheet.documentId, sheet.namespaceId);
    const query = objectOf(request.query);
    const offset = offsetOf(query.offset);
    const limit = limitOf(query.limit);
    const page = await deps.sheets.readRows(sheet, offset, limit);
    return {
      columns: columnsDto(page.columns),
      rows: page.rows,
      offset,
      limit,
      total: sheet.totalRows,
    };
  });
}

function sheetDto(
  sheet: ExcelSheet,
  documentPublicId: string,
  documentTitle: string,
): Record<string, unknown> {
  return {
    id: sheet.publicId,
    document_id: documentPublicId,
    document_title: documentTitle,
    sheet_index: sheet.sheetIndex,
    name: sheet.sheetName,
    header_row: sheet.headerRow,
    total_rows: sheet.totalRows,
    total_columns: sheet.totalColumns,
    columns: columnsDto(sheet.columns),
  };
}

function columnsDto(
  columns: ExcelColumn[],
): Array<{ source_name: string; name: string; type: string }> {
  return columns.map((column) => ({
    source_name: column.sourceName,
    name: column.name,
    type: column.type,
  }));
}

function offsetOf(value: unknown): number {
  const offset = integerOf(value);
  if (offset === undefined) {
    return 0;
  }
  if (offset < 0) {
    throw invalid("invalid_offset");
  }
  return offset;
}

function limitOf(value: unknown): number {
  const limit = integerOf(value);
  if (limit === undefined) {
    return DEFAULT_LIMIT;
  }
  if (limit < 1 || limit > MAX_LIMIT) {
    throw invalid("limit_must_be_1_to_200");
  }
  return limit;
}

function integerOf(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const text = typeof value === "number" ? String(value) : String(value);
  if (!/^-?[0-9]+$/.test(text)) {
    throw invalid("invalid_integer_query");
  }
  return Number(text);
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}
