import ExcelJS from "exceljs";
import { Readable } from "node:stream";
import {
  qaPairBulkCreateSchema,
  qaPairCreateSchema,
  qaPairSetEnabledSchema,
  qaPairSmartImportPreviewSchema,
  qaPairUpdateSchema,
  type QaPairImportResponse,
  type QaPairListResponse,
  type QaPairResponse,
  type QaPairSmartImportPreviewResponse,
} from "@corekg/contracts";
import type { AclAction, ResourceType } from "@corekg/shared";
import {
  AppError,
  allowAllPluginGate,
  readImportMultipart,
  readImportText,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { QaPairImportService } from "../application/qa-pair-import-service.js";
import type { QaPairService } from "../application/qa-pair-service.js";
import type { QaPair, QaPairWithChildren } from "../domain/qa-pair.js";
import type {
  AuthorizerLike,
  DocumentAuthenticator,
  SpaceDirectoryLike,
} from "./document.routes.js";

export interface QaPairRouteDeps {
  service: QaPairService;
  importer: QaPairImportService;
  readFile?: (fileName: string, body: Buffer) => Promise<string>;
  resolveFileSource?: (input: {
    orgId: number;
    namespaceId: number;
    fileName: string;
    sheetName: string;
    sheetIndex: number;
  }) => Promise<
    { documentPublicId: string; sheetPublicId?: string | undefined } | undefined
  >;
  authenticator: DocumentAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  gate?: NamespacePluginGate;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 200;
const MAX_IMPORT_ROWS = 500;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

export function registerQaPairRoutes(app: AppServer, deps: QaPairRouteDeps): void {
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

  // QA writes need the `document.qa` capability; GET stays available.
  const gate = deps.gate ?? allowAllPluginGate;
  const requireQaEnabled = (namespaceId: number): Promise<void> =>
    gate.requireEnabled(namespaceId, "document.qa");

  const resolveNamespace = async (
    orgId: number,
    publicId: string | undefined,
  ): Promise<number> => {
    if (publicId === undefined || publicId === "") {
      throw invalid("namespace_id_required");
    }
    const [namespaceId] = await deps.spaces.resolve(orgId, [publicId]);
    return namespaceId as number;
  };

  const namespaceField = (value: Record<string, unknown>): string | undefined =>
    stringField(value.namespace_id);

  const pairOf = async (orgId: number, publicId: string): Promise<QaPair> => {
    return deps.service.get({ orgId, publicId });
  };

  const pairDto = (pair: QaPairWithChildren): QaPairResponse => ({
    id: pair.publicId,
    question: pair.question,
    answer: pair.answer,
    source_from: pair.sourceFrom,
    ...(pair.sourceDocumentPublicId === null
      ? {}
      : { source_document_public_id: pair.sourceDocumentPublicId }),
    ...(pair.sourceSheetPublicId === null
      ? {}
      : { source_sheet_public_id: pair.sourceSheetPublicId }),
    ...(pair.sourceRow === null ? {} : { source_row: pair.sourceRow }),
    enabled: pair.status === "active",
    created_at: pair.createdAt.toISOString(),
    updated_at: pair.updatedAt.toISOString(),
    sub_questions: pair.subQuestions.map((child) => ({
      id: child.publicId,
      question: child.question,
      created_at: child.createdAt.toISOString(),
    })),
  });

  app.get("/v3/qa-pairs", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(query));
    await authorize(request, "read", "space", namespaceId, namespaceId);
    const offset = offsetOf(query.offset);
    const limit = limitOf(query.limit);
    const page = await deps.service.list({
      orgId: principal.orgId,
      namespaceId,
      offset,
      limit,
      ...(stringField(query.q) === undefined ? {} : { q: stringField(query.q) as string }),
    });
    const response: QaPairListResponse = {
      items: page.items.map(pairDto),
      total: page.total,
      offset,
      limit,
    };
    return response;
  });

  app.post("/v3/qa-pairs", { preHandler: authenticate }, async (request, reply) => {
    const parsed = qaPairCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const principal = principalOf(request);
    const namespaceId = await resolveNamespace(principal.orgId, parsed.data.namespace_id);
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const pair = await deps.service.create({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      question: parsed.data.question,
      answer: parsed.data.answer,
      ...(parsed.data.sub_questions === undefined
        ? {}
        : { subQuestions: parsed.data.sub_questions }),
    });
    return reply.status(201).send(pairDto(pair));
  });

  app.post("/v3/qa-pairs/bulk", { preHandler: authenticate }, async (request, reply) => {
    const parsed = qaPairBulkCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const principal = principalOf(request);
    const namespaceId = await resolveNamespace(principal.orgId, parsed.data.namespace_id);
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const created = await deps.service.bulkCreate({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      items: parsed.data.items.map((item) => ({
        question: item.question,
        answer: item.answer,
        ...(item.source_document_public_id === undefined
          ? {}
          : { sourceDocumentPublicId: item.source_document_public_id }),
        ...(item.source_sheet_public_id === undefined
          ? {}
          : { sourceSheetPublicId: item.source_sheet_public_id }),
        ...(item.source_row === undefined ? {} : { sourceRow: item.source_row }),
      })),
    });
    return reply.status(201).send({ created });
  });

  const readFile =
    deps.readFile ??
    ((fileName: string, body: Buffer) =>
      readImportText(fileName, body, { errorPrefix: "qa_import" }));

  app.post("/v3/qa-pairs/import/preview", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    if (request.isMultipart()) {
      const { file, fields } = await readImportMultipart(request, {
        errorPrefix: "qa_import",
      });
      const namespaceId = await resolveNamespace(principal.orgId, namespaceField(fields));
      await authorize(request, "write", "space", namespaceId, namespaceId);
      await requireQaEnabled(namespaceId);
      const text = await readFile(file.name, file.body);
      const response: QaPairSmartImportPreviewResponse = await deps.importer.preview({
        orgId: principal.orgId,
        namespaceId,
        text,
      });
      return response;
    }
    const parsed = qaPairSmartImportPreviewSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const namespaceId = await resolveNamespace(principal.orgId, parsed.data.namespace_id);
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const response: QaPairSmartImportPreviewResponse = await deps.importer.preview({
      orgId: principal.orgId,
      namespaceId,
      text: parsed.data.text,
    });
    return response;
  });

  app.post("/v3/qa-pairs/import", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { file, fields } = await readMultipart(request);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(fields));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const rows = await parseQaWorkbook(file.name, file.body);
    const first = rows[0];
    const source =
      first === undefined || deps.resolveFileSource === undefined
        ? undefined
        : await deps.resolveFileSource({
            orgId: principal.orgId,
            namespaceId,
            fileName: file.name,
            sheetName: first.sheetName,
            sheetIndex: first.sheetIndex,
          });
    const items = rows.map((row) => ({
      question: row.question,
      answer: row.answer,
      ...(source === undefined
        ? {}
        : {
            source_document_public_id: source.documentPublicId,
            ...(source.sheetPublicId === undefined
              ? {}
              : {
                  source_sheet_public_id: source.sheetPublicId,
                  source_row: row.row,
                }),
          }),
    }));
    const response: QaPairImportResponse = { items, total: items.length };
    return response;
  });

  app.post("/v3/qa-pairs/enabled", { preHandler: authenticate }, async (request) => {
    const parsed = qaPairSetEnabledSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const principal = principalOf(request);
    const namespaceId = await resolveNamespace(principal.orgId, parsed.data.namespace_id);
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const changed = await deps.service.setEnabled({
      orgId: principal.orgId,
      publicIds: parsed.data.ids,
      enabled: parsed.data.enabled,
    });
    return { changed };
  });

  app.patch("/v3/qa-pairs/:id", { preHandler: authenticate }, async (request) => {
    const parsed = qaPairUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid("invalid_request");
    }
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const pair = await pairOf(principal.orgId, id);
    await authorize(request, "write", "space", pair.namespaceId, pair.namespaceId);
    await requireQaEnabled(pair.namespaceId);
    const body = parsed.data;
    return pairDto(
      await deps.service.update({
        orgId: principal.orgId,
        actorId: principal.userId,
        publicId: id,
        ...(body.question === undefined ? {} : { question: body.question }),
        ...(body.answer === undefined ? {} : { answer: body.answer }),
        ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
        ...(body.sub_questions === undefined
          ? {}
          : {
              subQuestions: body.sub_questions.map((item) => ({
                ...(item.id === undefined ? {} : { id: item.id }),
                question: item.question,
                ...(item.deleted === undefined ? {} : { deleted: item.deleted }),
              })),
            }),
      }),
    );
  });

  app.delete("/v3/qa-pairs/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const pair = await pairOf(principal.orgId, id);
    await authorize(request, "write", "space", pair.namespaceId, pair.namespaceId);
    await requireQaEnabled(pair.namespaceId);
    await deps.service.delete({ orgId: principal.orgId, publicId: id });
    return reply.status(204).send();
  });
}

interface MultipartFile {
  name: string;
  mimeType: string;
  body: Buffer;
}

async function readMultipart(
  request: FastifyRequest,
): Promise<{ file: MultipartFile; fields: Record<string, string> }> {
  const fields: Record<string, string> = {};
  let file: MultipartFile | undefined;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (file !== undefined) {
        throw invalid("multiple_files");
      }
      file = {
        name: part.filename,
        mimeType: part.mimetype,
        body: await part.toBuffer(),
      };
    } else {
      fields[part.fieldname] = String(part.value);
    }
  }
  if (file === undefined) {
    throw invalid("file_required");
  }
  return { file, fields };
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const cell = value as {
      richText?: Array<{ text?: string }>;
      text?: unknown;
      result?: unknown;
    };
    if (Array.isArray(cell.richText)) {
      return cell.richText.map((part) => part.text ?? "").join("");
    }
    if (cell.text !== undefined) {
      return cellText(cell.text as ExcelJS.CellValue);
    }
    if (cell.result !== undefined) {
      return cellText(cell.result as ExcelJS.CellValue);
    }
    return "";
  }
  return String(value);
}

/**
 * QA import template: first sheet, row 1 is the header, column 1 is the
 * question and column 2 the answer. Blank pairs are skipped, not an error.
 */
interface ParsedQaRow {
  question: string;
  answer: string;
  sheetName: string;
  sheetIndex: number;
  row: number;
}

async function parseQaWorkbook(
  fileName: string,
  body: Buffer,
): Promise<ParsedQaRow[]> {
  const workbook = new ExcelJS.Workbook();
  try {
    if (/\.csv$/i.test(fileName)) {
      await workbook.csv.read(Readable.from(body));
    } else {
      await workbook.xlsx.load(body as unknown as ExcelJS.Buffer);
    }
  } catch {
    throw invalid("qa_file_unreadable");
  }
  const sheet = workbook.worksheets[0];
  if (sheet === undefined) {
    throw invalid("qa_file_has_no_sheet");
  }
  const items: ParsedQaRow[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || items.length >= MAX_IMPORT_ROWS) {
      return;
    }
    const question = cellText(row.getCell(1).value).trim();
    const answer = cellText(row.getCell(2).value).trim();
    if (question !== "" && answer !== "") {
      items.push({
        question,
        answer,
        sheetName: sheet.name,
        sheetIndex: workbook.worksheets.indexOf(sheet),
        row: rowNumber,
      });
    }
  });
  return items;
}

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function offsetOf(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function limitOf(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  const limit = Number.isInteger(parsed) ? parsed : DEFAULT_LIMIT;
  return Math.min(Math.max(limit, 1), MAX_LIMIT);
}
