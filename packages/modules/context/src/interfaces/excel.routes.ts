import type { AclAction, ResourceType } from "@corekg/shared";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { ExcelChatPort, ExcelQueryPort, ChatMessage } from "../application/ports.js";
import type { ExcelQaService } from "../application/excel-qa-service.js";

export interface ContextPrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
  sysRole?: string | undefined;
}

export interface ContextAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): ContextPrincipal;
}

export interface NamespaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export type SpaceDirectoryLike = NamespaceDirectoryLike;

export interface AuthorizerLike {
  require(input: {
    principal: ContextPrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    namespaceId: number;
    /** @deprecated use namespaceId */
    spaceId?: number;
  }): Promise<void>;
}

export interface ExcelRouteDeps {
  service: ExcelQaService;
  tables: ExcelQueryPort;
  authenticator: ContextAuthenticator;
  spaces: NamespaceDirectoryLike;
  authorizer: AuthorizerLike;
}

/** Adapts the model gateway's `qa` scene to the service's `chat` port. */
export function createModelChatPort(gateway: {
  chat(input: {
    orgId: number;
    scene: "qa";
    messages: ChatMessage[];
  }): Promise<{ content: string }>;
}): ExcelChatPort {
  return {
    async chat(input) {
      const result = await gateway.chat({ orgId: input.orgId, scene: "qa", messages: input.messages });
      return result.content;
    },
  };
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError =>
  new AppError("excel_sheet_not_found", 404, "excel_sheet_not_found");

export function registerExcelQaRoutes(app: AppServer, deps: ExcelRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/excel/ask", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const namespacePublicId =
      stringField(body, "namespace_id") ?? stringField(body, "space_id");
    if (namespacePublicId === undefined || namespacePublicId === "") {
      throw invalid("namespace_id_required");
    }
    const question = stringField(body, "question");
    if (question === undefined || question.trim() === "") {
      throw invalid("question_required");
    }
    const sheetIds = stringArray(body.sheet_ids);
    if (sheetIds.length === 0) {
      throw invalid("sheet_ids_required");
    }
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [namespacePublicId]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });

    const sheets = await deps.tables.findSheets(principal.orgId, sheetIds);
    if (sheets.length !== new Set(sheetIds).size) {
      throw notFound();
    }
    for (const sheet of sheets) {
      if (sheet.namespaceId !== namespaceId) {
        throw new AppError("permission_denied", 403, "sheet_outside_namespace");
      }
      await deps.authorizer.require({
        principal,
        action: "read",
        resourceType: "document",
        resourceId: sheet.documentId,
        namespaceId: sheet.namespaceId,
      });
    }
    return deps.service.ask({ orgId: principal.orgId, sheets, question });
  });
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw invalid("sheet_ids_required");
  }
  return value.map((entry) => {
    if (typeof entry !== "string" || entry === "") {
      throw invalid("sheet_ids_must_be_strings");
    }
    return entry;
  });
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
