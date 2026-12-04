import type { AclAction, ResourceType } from "@corekg/shared";
import {
  chatAskSchema,
  chatSessionCreateSchema,
  type ChatAskResponse,
  type ChatMessageResponse,
  type ChatReferenceResponse,
  type ChatSessionResponse,
} from "@corekg/contracts";
import type { ExcelQueryPort, ExcelSheetRef } from "@corekg/context";
import { AppError, getRequestContext, toApiError, type AppServer } from "@corekg/framework";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ChatMessage } from "../domain/message.js";
import type { ChatSession } from "../domain/session.js";
import type { ChatStreamEvent } from "../application/chat-service.js";
import type { ChatService } from "../application/chat-service.js";
import type { ChatRepository } from "../application/ports.js";

export interface ChatPrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
  sysRole?: string | undefined;
}

export interface ChatAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): ChatPrincipal;
}

export interface SpaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export interface AuthorizerLike {
  require(input: {
    principal: ChatPrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    spaceId: number;
  }): Promise<void>;
}

export interface ChatRouteDeps {
  service: ChatService;
  repository: ChatRepository;
  authenticator: ChatAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  tables: ExcelQueryPort;
}

export function registerChatRoutes(app: AppServer, deps: ChatRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/chat/sessions", { preHandler: authenticate }, async (request) => {
    const parsed = chatSessionCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    const principal = principalOf(request);
    const spaceIds = await deps.spaces.resolve(
      principal.orgId,
      parsed.data.space_public_ids,
    );
    for (const spaceId of spaceIds) {
      await deps.authorizer.require({
        principal,
        action: "read",
        resourceType: "space",
        resourceId: spaceId,
        spaceId,
      });
    }
    const session = await deps.service.createSession({
      orgId: principal.orgId,
      userId: principal.userId,
      spaceIds,
      mode: parsed.data.mode ?? "forest",
      ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
    });
    return sessionResponse(session, await deps.spaces.publicIds(principal.orgId, spaceIds));
  });

  app.post(
    "/v3/chat/sessions/:sessionPublicId/messages",
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = chatAskSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError("invalid_argument", 400, "invalid_request");
      }
      const principal = principalOf(request);
      const params = request.params as { sessionPublicId: string };
      const session = await deps.repository.findSessionByPublicId(
        principal.orgId,
        params.sessionPublicId,
      );
      if (session === undefined || session.userId !== principal.userId) {
        throw new AppError("not_found", 404, "chat_session_not_found");
      }

      const mode = parsed.data.mode ?? session.mode;
      const sheets = mode === "excel" ? await excelSheets(deps, principal, session, parsed.data.sheet_public_ids) : undefined;
      if (mode === "excel" && sheets === undefined) {
        throw new AppError("invalid_argument", 400, "sheet_ids_required");
      }
      const askInput = {
        orgId: principal.orgId,
        userId: principal.userId,
        sessionId: session.id,
        question: parsed.data.question,
        ...(parsed.data.mode === undefined ? {} : { mode: parsed.data.mode }),
        ...(sheets === undefined ? {} : { sheets }),
      };
      if (parsed.data.stream !== true) {
        const result = await deps.service.ask(askInput);
        const response: ChatAskResponse = {
          user_message: messageResponse(result.userMessage),
          message: messageResponse(result.answer),
          references: result.answer.references.map(referenceResponse),
          degraded: result.answer.degraded,
          usage: { in: result.answer.tokensIn, out: result.answer.tokensOut },
          trace_id: traceId(),
        };
        return response;
      }
      return streamAnswer(request, reply, deps.service, askInput);
    },
  );
}

async function excelSheets(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  session: ChatSession,
  publicIds: string[] | undefined,
): Promise<ExcelSheetRef[]> {
  if (publicIds === undefined || publicIds.length === 0) {
    throw new AppError("invalid_argument", 400, "sheet_ids_required");
  }
  const sheets = await deps.tables.findSheets(principal.orgId, publicIds);
  if (sheets.length !== new Set(publicIds).size) {
    throw new AppError("not_found", 404, "sheet_not_found");
  }
  for (const sheet of sheets) {
    if (!session.spaceIds.includes(sheet.spaceId)) {
      throw new AppError("not_found", 404, "sheet_not_found");
    }
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "document",
      resourceId: sheet.documentId,
      spaceId: sheet.spaceId,
    });
  }
  return sheets;
}

async function streamAnswer(
  request: FastifyRequest,
  reply: FastifyReply,
  service: ChatService,
  input: Parameters<ChatService["ask"]>[0],
): Promise<FastifyReply> {
  const controller = new AbortController();
  const abort = () => {
    if (!reply.raw.writableEnded) {
      controller.abort();
    }
  };
  request.raw.on("close", abort);

  const events = service.askStream({ ...input, signal: controller.signal });
  const iterator = events[Symbol.asyncIterator]();
  // Prime before touching the socket so 429/501/503 stay normal JSON responses.
  let next = await iterator.next();
  if (next.done) {
    throw new AppError("internal_error", 500, "chat_stream_empty");
  }

  reply.hijack();
  reply.raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  try {
    while (!next.done) {
      const event = next.value;
      writeEvent(reply, event);
      if (event.type === "done" || event.type === "error") {
        break;
      }
      next = await iterator.next();
    }
  } finally {
    request.raw.off("close", abort);
    await iterator.return?.(undefined);
    if (!reply.raw.writableEnded) {
      reply.raw.end();
    }
  }
  return reply;
}

function writeEvent(reply: FastifyReply, event: ChatStreamEvent): void {
  switch (event.type) {
    case "message":
      writeSse(reply, "message", {
        message_public_id: event.message.publicId,
        role: event.message.role,
        status: event.message.status,
      });
      return;
    case "delta":
      writeSse(reply, "delta", { content: event.content });
      return;
    case "references":
      writeSse(reply, "references", {
        items: event.references.map(referenceResponse),
      });
      return;
    case "done":
      writeSse(reply, "done", {
        message_public_id: event.message.publicId,
        status: event.message.status,
        usage: { in: event.usage.in, out: event.usage.out },
        degraded: event.degraded,
      });
      return;
    case "error":
      writeSse(reply, "error", toApiError(event.error, traceId()));
      return;
  }
}

function writeSse(reply: FastifyReply, event: string, data: unknown): void {
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function messageResponse(message: ChatMessage): ChatMessageResponse {
  return {
    public_id: message.publicId,
    role: message.role,
    content: message.content,
    status: message.status,
    mode: message.mode,
    references: message.references.map(referenceResponse),
    degraded: message.degraded,
    tokens_in: message.tokensIn,
    tokens_out: message.tokensOut,
    error: message.error,
    created_at: message.createdAt.toISOString(),
  };
}

function referenceResponse(reference: ChatMessage["references"][number]): ChatReferenceResponse {
  return {
    ref_public_id: reference.refPublicId,
    type: reference.type,
    ...(reference.passagePublicId === undefined
      ? {}
      : { passage_public_id: reference.passagePublicId }),
    ...(reference.documentPublicId === undefined
      ? {}
      : { document_public_id: reference.documentPublicId }),
    ...(reference.documentVersionPublicId === undefined
      ? {}
      : { document_version_public_id: reference.documentVersionPublicId }),
    page: reference.page,
    block_id: reference.blockId,
  };
}

function sessionResponse(session: ChatSession, spacePublicIds: Map<number, string>): ChatSessionResponse {
  return {
    public_id: session.publicId,
    space_public_ids: session.spaceIds.map((spaceId) => spacePublicIds.get(spaceId) ?? ""),
    mode: session.mode,
    title: session.title,
    created_at: session.createdAt.toISOString(),
    updated_at: session.updatedAt.toISOString(),
  };
}

function traceId(): string {
  return getRequestContext()?.traceId ?? "";
}
