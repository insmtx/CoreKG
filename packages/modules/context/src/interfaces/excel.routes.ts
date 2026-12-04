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

export interface SpaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export interface AuthorizerLike {
  require(input: {
    principal: ContextPrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    spaceId: number;
  }): Promise<void>;
}

export interface ExcelRouteDeps {
  service: ExcelQaService;
  tables: ExcelQueryPort;
  authenticator: ContextAuthenticator;
  spaces: SpaceDirectoryLike;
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
    const spacePublicId = stringField(body, "space_id");
    if (spacePublicId === undefined || spacePublicId === "") {
      throw invalid("space_id_required");
    }
    const question = stringField(body, "question");
    if (question === undefined || question.trim() === "") {
      throw invalid("question_required");
    }
    const sheetIds = stringArray(body.sheet_ids);
    if (sheetIds.length === 0) {
      throw invalid("sheet_ids_required");
    }
    const [spaceId] = await deps.spaces.resolve(principal.orgId, [spacePublicId]);
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: spaceId as number,
      spaceId: spaceId as number,
    });

    const sheets = await deps.tables.findSheets(principal.orgId, sheetIds);
    if (sheets.length !== new Set(sheetIds).size) {
      throw notFound();
    }
    for (const sheet of sheets) {
      if (sheet.spaceId !== spaceId) {
        throw new AppError("permission_denied", 403, "sheet_outside_space");
      }
      await deps.authorizer.require({
        principal,
        action: "read",
        resourceType: "document",
        resourceId: sheet.documentId,
        spaceId: sheet.spaceId,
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
