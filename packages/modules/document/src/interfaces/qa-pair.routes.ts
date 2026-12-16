import ExcelJS from "exceljs";
import { Readable } from "node:stream";
import type { AclAction, ResourceType } from "@corekg/shared";
import { AppError, allowAllPluginGate, type AppServer, type NamespacePluginGate } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { QaPairService } from "../application/qa-pair-service.js";
import type { QaPair, QaPairWithChildren } from "../domain/qa-pair.js";
import type {
  AuthorizerLike,
  DocumentAuthenticator,
  SpaceDirectoryLike,
} from "./document.routes.js";

export interface QaPairRouteDeps {
  service: QaPairService;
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

  const pairDto = (pair: QaPairWithChildren): Record<string, unknown> => ({
    id: pair.publicId,
    question: pair.question,
    answer: pair.answer,
    source_from: pair.sourceFrom,
    enabled: pair.status === "active",
    created_at: pair.createdAt,
    updated_at: pair.updatedAt,
    sub_questions: pair.subQuestions.map((child) => ({
      id: child.publicId,
      question: child.question,
      created_at: child.createdAt,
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
    return {
      items: page.items.map(pairDto),
      total: page.total,
      offset,
      limit,
    };
  });

  app.post("/v3/qa-pairs", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(body));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const pair = await deps.service.create({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      question: body.question as string,
      answer: body.answer as string,
      ...(Array.isArray(body.sub_questions)
        ? { subQuestions: body.sub_questions as string[] }
        : {}),
    });
    return reply.status(201).send(pairDto(pair));
  });

  app.post("/v3/qa-pairs/bulk", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(body));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const items = Array.isArray(body.items) ? body.items : [];
    const created = await deps.service.bulkCreate({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      items: items as Array<{ question: string; answer: string }>,
    });
    return reply.status(201).send({ created });
  });

  app.post("/v3/qa-pairs/import", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { file, fields } = await readMultipart(request);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(fields));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const rows = await parseQaWorkbook(file.name, file.body);
    return { items: rows, total: rows.length };
  });

  app.post("/v3/qa-pairs/enabled", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(body));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    await requireQaEnabled(namespaceId);
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === "string") : [];
    const changed = await deps.service.setEnabled({
      orgId: principal.orgId,
      publicIds: ids as string[],
      enabled: body.enabled === true,
    });
    return { changed };
  });

  app.patch("/v3/qa-pairs/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const pair = await pairOf(principal.orgId, id);
    await authorize(request, "write", "space", pair.namespaceId, pair.namespaceId);
    await requireQaEnabled(pair.namespaceId);
    const body = objectOf(request.body);
    return pairDto(
      await deps.service.update({
        orgId: principal.orgId,
        actorId: principal.userId,
        publicId: id,
        ...(typeof body.question === "string" ? { question: body.question } : {}),
        ...(typeof body.answer === "string" ? { answer: body.answer } : {}),
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(Array.isArray(body.sub_questions)
          ? {
              subQuestions: body.sub_questions as Array<{
                id?: string;
                question: string;
                deleted?: boolean;
              }>,
            }
          : {}),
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
async function parseQaWorkbook(
  fileName: string,
  body: Buffer,
): Promise<Array<{ question: string; answer: string }>> {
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
  const items: Array<{ question: string; answer: string }> = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || items.length >= MAX_IMPORT_ROWS) {
      return;
    }
    const question = cellText(row.getCell(1).value).trim();
    const answer = cellText(row.getCell(2).value).trim();
    if (question !== "" && answer !== "") {
      items.push({ question, answer });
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
