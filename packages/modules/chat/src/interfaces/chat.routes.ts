import type { AclAction, ResourceType } from "@corekg/shared";
import {
  chatAskSchema,
  chatFeedbackSchema,
  chatProjectCreateSchema,
  chatProjectPatchSchema,
  chatSessionCreateSchema,
  chatSessionListQuerySchema,
  chatSessionMoveSchema,
  chatSessionPatchSchema,
  type ChatAskResponse,
  type ChatFavoriteListResponse,
  type ChatFeedbackResponse,
  type ChatMessageListResponse,
  type ChatMessageResponse,
  type ChatProjectListResponse,
  type ChatProjectResponse,
  type ChatReferenceResponse,
  type ChatSessionListResponse,
  type ChatSessionResponse,
} from "@corekg/contracts";
import type { ExcelQueryPort, ExcelSheetRef } from "@corekg/context";
import { AppError, getRequestContext, toApiError, type AppServer } from "@corekg/framework";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ChatMessage } from "../domain/message.js";
import type { ChatProject, ChatSession } from "../domain/session.js";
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

export interface NamespaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export type SpaceDirectoryLike = NamespaceDirectoryLike;

export interface AuthorizerLike {
  require(input: {
    principal: ChatPrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    namespaceId: number;
  }): Promise<void>;
}

export interface ChatRouteDeps {
  service: ChatService;
  repository: ChatRepository;
  authenticator: ChatAuthenticator;
  spaces: NamespaceDirectoryLike;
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
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [
      parsed.data.namespace_id,
    ]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace not found");
    }
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    const project = await projectOf(deps, principal, parsed.data.project_public_id);
    if (project !== undefined && project.namespaceId !== namespaceId) {
      throw new AppError("invalid_argument", 400, "project_namespace_mismatch");
    }
    const session = await deps.service.createSession({
      orgId: principal.orgId,
      userId: principal.userId,
      namespaceId,
      mode: parsed.data.mode ?? "forest",
      ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
      ...(project === undefined ? {} : { projectId: project.id }),
    });
    const publicIds = await deps.spaces.publicIds(principal.orgId, [namespaceId]);
    return sessionResponse(session, publicIds.get(namespaceId) ?? "");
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
      await deps.service.assertModeEnabled(mode, session.namespaceId);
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

  app.get("/v3/chat/sessions", { preHandler: authenticate }, async (request) => {
    const parsed = chatSessionListQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    const principal = principalOf(request);
    const query = parsed.data;
    const limit = limitOf(query.limit);
    const beforeId = await sessionCursor(deps, principal, query.cursor);
    const projectId = await projectFilter(deps, principal, query.project_id);
    const namespaceId = await namespaceFilter(deps, principal, query.namespace_id);
    const sessions = await deps.repository.listSessions({
      orgId: principal.orgId,
      userId: principal.userId,
      ...(projectId === undefined ? {} : { projectId }),
      ...(namespaceId === undefined ? {} : { namespaceId }),
      ...(query.mode === undefined ? {} : { mode: query.mode }),
      ...(beforeId === undefined ? {} : { beforeId }),
      limit,
    });
    const publicIds = await deps.spaces.publicIds(
      principal.orgId,
      [...new Set(sessions.map((session) => session.namespaceId))],
    );
    const response: ChatSessionListResponse = {
      items: sessions.map((session) =>
        sessionResponse(session, publicIds.get(session.namespaceId) ?? ""),
      ),
      next_cursor: sessions.length === limit ? (sessions.at(-1)?.publicId ?? null) : null,
    };
    return response;
  });

  app.get(
    "/v3/chat/sessions/:sessionPublicId",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const session = await ownedSession(deps, principal, paramOf(request, "sessionPublicId"));
      const publicIds = await deps.spaces.publicIds(principal.orgId, [session.namespaceId]);
      return sessionResponse(session, publicIds.get(session.namespaceId) ?? "");
    },
  );

  app.patch(
    "/v3/chat/sessions/:sessionPublicId",
    { preHandler: authenticate },
    async (request) => {
      const parsed = chatSessionPatchSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError("invalid_argument", 400, "invalid_request");
      }
      const principal = principalOf(request);
      const session = await ownedSession(deps, principal, paramOf(request, "sessionPublicId"));
      await deps.repository.updateSession(principal.orgId, principal.userId, session.id, {
        title: parsed.data.title,
      });
      const updated = await deps.repository.findSession(principal.orgId, session.id);
      const current = updated ?? { ...session, title: parsed.data.title };
      const publicIds = await deps.spaces.publicIds(principal.orgId, [current.namespaceId]);
      return sessionResponse(current, publicIds.get(current.namespaceId) ?? "");
    },
  );

  app.delete(
    "/v3/chat/sessions/:sessionPublicId",
    { preHandler: authenticate },
    async (request, reply) => {
      const principal = principalOf(request);
      const session = await deps.repository.findByPublicIdIncludingDeleted(
        principal.orgId,
        paramOf(request, "sessionPublicId"),
      );
      if (session === undefined || session.userId !== principal.userId) {
        throw new AppError("not_found", 404, "chat_session_not_found");
      }
      await deps.repository.updateSession(principal.orgId, principal.userId, session.id, {
        status: "deleted",
      });
      return reply.code(204).send();
    },
  );

  app.post(
    "/v3/chat/sessions/:sessionPublicId/move",
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = chatSessionMoveSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError("invalid_argument", 400, "invalid_request");
      }
      const principal = principalOf(request);
      const session = await ownedSession(deps, principal, paramOf(request, "sessionPublicId"));
      const project = await projectOf(deps, principal, parsed.data.project_public_id ?? undefined);
      if (project !== undefined && project.namespaceId !== session.namespaceId) {
        throw new AppError("invalid_argument", 400, "project_namespace_mismatch");
      }
      await deps.repository.updateSession(principal.orgId, principal.userId, session.id, {
        projectId: project?.id ?? null,
      });
      return reply.code(204).send();
    },
  );

  app.get("/v3/chat/projects", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const projects = await deps.repository.listProjects(principal.orgId, principal.userId);
    const publicIds = await deps.spaces.publicIds(
      principal.orgId,
      [...new Set(projects.map((project) => project.namespaceId))],
    );
    const response: ChatProjectListResponse = {
      items: projects.map((project) =>
        projectResponse(project, publicIds.get(project.namespaceId) ?? ""),
      ),
    };
    return response;
  });

  app.post("/v3/chat/projects", { preHandler: authenticate }, async (request) => {
    const parsed = chatProjectCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    const principal = principalOf(request);
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [
      parsed.data.namespace_id,
    ]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace not found");
    }
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    const project = await deps.repository.createProject({
      orgId: principal.orgId,
      userId: principal.userId,
      namespaceId,
      name: parsed.data.name,
    });
    return projectResponse(project, parsed.data.namespace_id);
  });

  app.get(
    "/v3/chat/projects/:projectPublicId",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const project = await projectOf(
        deps,
        principal,
        paramOf(request, "projectPublicId"),
      );
      if (project === undefined) {
        throw new AppError("not_found", 404, "chat_project_not_found");
      }
      const publicIds = await deps.spaces.publicIds(principal.orgId, [
        project.namespaceId,
      ]);
      return projectResponse(project, publicIds.get(project.namespaceId) ?? "");
    },
  );

  app.patch(
    "/v3/chat/projects/:projectPublicId",
    { preHandler: authenticate },
    async (request) => {
      const parsed = chatProjectPatchSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError("invalid_argument", 400, "invalid_request");
      }
      const principal = principalOf(request);
      const project = await projectOf(
        deps,
        principal,
        paramOf(request, "projectPublicId"),
      );
      if (project === undefined) {
        throw new AppError("not_found", 404, "chat_project_not_found");
      }
      await deps.repository.renameProject(
        principal.orgId,
        principal.userId,
        project.id,
        parsed.data.name,
      );
      const publicIds = await deps.spaces.publicIds(principal.orgId, [
        project.namespaceId,
      ]);
      return projectResponse(
        { ...project, name: parsed.data.name },
        publicIds.get(project.namespaceId) ?? "",
      );
    },
  );

  app.delete(
    "/v3/chat/projects/:projectPublicId",
    { preHandler: authenticate },
    async (request, reply) => {
      const principal = principalOf(request);
      const project = await projectOf(
        deps,
        principal,
        paramOf(request, "projectPublicId"),
      );
      if (project === undefined) {
        throw new AppError("not_found", 404, "chat_project_not_found");
      }
      const query = request.query as { move_to_free?: string };
      const moveToFree = query.move_to_free === "true" || query.move_to_free === "1";
      await deps.repository.deleteProject(
        principal.orgId,
        principal.userId,
        project.id,
        moveToFree,
      );
      return reply.code(204).send();
    },
  );

  app.get(
    "/v3/chat/sessions/:sessionPublicId/messages",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const session = await ownedSession(deps, principal, paramOf(request, "sessionPublicId"));
      const query = request.query as { before_id?: string; limit?: string };
      const limit = limitOf(query.limit);
      let beforeId: number | undefined;
      if (query.before_id !== undefined) {
        const cursor = await deps.repository.findMessageByPublicId(
          principal.orgId,
          query.before_id,
        );
        if (cursor === undefined || cursor.sessionId !== session.id) {
          throw new AppError("invalid_argument", 400, "invalid_cursor");
        }
        beforeId = cursor.id;
      }
      const messages = await deps.repository.listMessages({
        orgId: principal.orgId,
        sessionId: session.id,
        ...(beforeId === undefined ? {} : { beforeId }),
        limit,
      });
      const response: ChatMessageListResponse = {
        items: messages.map(messageResponse),
        next_cursor: messages.length === limit ? (messages.at(-1)?.publicId ?? null) : null,
      };
      return response;
    },
  );

  app.post(
    "/v3/chat/messages/:messagePublicId/feedback",
    { preHandler: authenticate },
    async (request) => {
      const parsed = chatFeedbackSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new AppError("invalid_argument", 400, "invalid_request");
      }
      const principal = principalOf(request);
      const message = await ownedMessage(deps, principal, paramOf(request, "messagePublicId"));
      const feedback = await deps.repository.upsertFeedback({
        orgId: principal.orgId,
        messageId: message.id,
        userId: principal.userId,
        rating: parsed.data.rating,
        ...(parsed.data.comment === undefined ? {} : { comment: parsed.data.comment }),
      });
      const response: ChatFeedbackResponse = {
        public_id: feedback.publicId,
        message_public_id: message.publicId,
        rating: feedback.rating,
        comment: feedback.comment,
      };
      return response;
    },
  );

  app.post(
    "/v3/chat/messages/:messagePublicId/favorite",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const message = await ownedMessage(deps, principal, paramOf(request, "messagePublicId"));
      const added = await deps.repository.addFavorite({
        orgId: principal.orgId,
        messageId: message.id,
        userId: principal.userId,
      });
      return { favorited: added || (await isFavorite(deps, principal, message.id)) };
    },
  );

  app.delete(
    "/v3/chat/messages/:messagePublicId/favorite",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const message = await ownedMessage(deps, principal, paramOf(request, "messagePublicId"));
      await deps.repository.removeFavorite({
        orgId: principal.orgId,
        messageId: message.id,
        userId: principal.userId,
      });
      return { favorited: false };
    },
  );

  app.get("/v3/chat/favorites", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = request.query as { limit?: string };
    const messages = await deps.repository.listFavorites({
      orgId: principal.orgId,
      userId: principal.userId,
      limit: limitOf(query.limit),
    });
    const response: ChatFavoriteListResponse = {
      items: messages.map(messageResponse),
    };
    return response;
  });
}

function paramOf(request: FastifyRequest, key: string): string {
  const value = (request.params as Record<string, string | undefined>)[key];
  if (value === undefined) {
    throw new AppError("invalid_argument", 400, "invalid_request");
  }
  return value;
}

function limitOf(raw: string | undefined): number {
  const value = raw === undefined ? 20 : Number(raw);
  if (!Number.isInteger(value)) {
    return 20;
  }
  return Math.min(Math.max(value, 1), 100);
}

async function ownedSession(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  publicId: string,
): Promise<ChatSession> {
  const session = await deps.repository.findSessionByPublicId(principal.orgId, publicId);
  if (session === undefined || session.userId !== principal.userId) {
    throw new AppError("not_found", 404, "chat_session_not_found");
  }
  return session;
}

async function ownedMessage(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  publicId: string,
): Promise<ChatMessage> {
  const message = await deps.repository.findMessageByPublicId(principal.orgId, publicId);
  const session =
    message === undefined
      ? undefined
      : await deps.repository.findSession(principal.orgId, message.sessionId);
  if (message === undefined || session === undefined || session.userId !== principal.userId) {
    throw new AppError("not_found", 404, "chat_message_not_found");
  }
  return message;
}

async function sessionCursor(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  cursor: string | undefined,
): Promise<number | undefined> {
  if (cursor === undefined) {
    return undefined;
  }
  const session = await deps.repository.findSessionByPublicId(principal.orgId, cursor);
  if (session === undefined || session.userId !== principal.userId) {
    throw new AppError("invalid_argument", 400, "invalid_cursor");
  }
  return session.id;
}

async function isFavorite(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  messageId: number,
): Promise<boolean> {
  const favorites = await deps.repository.listFavorites({
    orgId: principal.orgId,
    userId: principal.userId,
    limit: 100,
  });
  return favorites.some((message) => message.id === messageId);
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
    if (sheet.namespaceId !== session.namespaceId) {
      throw new AppError("not_found", 404, "sheet_not_found");
    }
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "document",
      resourceId: sheet.documentId,
      namespaceId: sheet.namespaceId,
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
  if (reference.kind === "qa") {
    return {
      kind: "qa",
      ref_public_id: reference.refPublicId,
      type: reference.type,
      page: reference.page,
      block_id: reference.blockId,
      ...(reference.quote === undefined ? {} : { quote: reference.quote }),
      ...(reference.sourceDocumentPublicId === undefined
        ? {}
        : { source_document_public_id: reference.sourceDocumentPublicId }),
      ...(reference.sourceSheetPublicId === undefined
        ? {}
        : { source_sheet_public_id: reference.sourceSheetPublicId }),
      ...(reference.sourceRow === undefined ? {} : { source_row: reference.sourceRow }),
    };
  }
  if (reference.kind === "external") {
    return {
      kind: "external",
      ref_public_id: reference.refPublicId,
      type: reference.type,
      page: reference.page,
      block_id: reference.blockId,
      ...(reference.quote === undefined ? {} : { quote: reference.quote }),
    };
  }
  return {
    kind: "passage",
    ref_public_id: reference.refPublicId,
    type: reference.type,
    passage_public_id: reference.passagePublicId,
    ...(reference.documentPublicId === undefined
      ? {}
      : { document_public_id: reference.documentPublicId }),
    ...(reference.documentVersionPublicId === undefined
      ? {}
      : { document_version_public_id: reference.documentVersionPublicId }),
    page: reference.page,
    block_id: reference.blockId,
    ...(reference.headingPath === undefined ? {} : { heading_path: reference.headingPath }),
    ...(reference.quote === undefined ? {} : { quote: reference.quote }),
  };
}

function projectResponse(
  project: ChatProject,
  namespacePublicId: string,
): ChatProjectResponse {
  return {
    public_id: project.publicId,
    name: project.name,
    namespace_id: namespacePublicId,
    created_at: project.createdAt.toISOString(),
    updated_at: project.updatedAt.toISOString(),
  };
}

async function projectOf(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  publicId: string | undefined,
): Promise<ChatProject | undefined> {
  if (publicId === undefined || publicId === "") {
    return undefined;
  }
  const project = await deps.repository.findProjectByPublicId(
    principal.orgId,
    principal.userId,
    publicId,
  );
  if (project === undefined) {
    throw new AppError("not_found", 404, "chat_project_not_found");
  }
  return project;
}

async function namespaceFilter(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  publicId: string | undefined,
): Promise<number | undefined> {
  if (publicId === undefined || publicId === "") {
    return undefined;
  }
  const [namespaceId] = await deps.spaces.resolve(principal.orgId, [publicId]);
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
  return namespaceId;
}

async function projectFilter(
  deps: ChatRouteDeps,
  principal: ChatPrincipal,
  raw: string | undefined,
): Promise<number | null | undefined> {
  if (raw === undefined || raw === "") {
    return undefined;
  }
  if (raw === "none" || raw === "-1" || raw === "0") {
    return null;
  }
  const project = await projectOf(deps, principal, raw);
  return project?.id;
}

function sessionResponse(
  session: ChatSession,
  namespacePublicId: string,
): ChatSessionResponse {
  return {
    public_id: session.publicId,
    namespace_id: namespacePublicId,
    mode: session.mode,
    title: session.title,
    created_at: session.createdAt.toISOString(),
    updated_at: session.updatedAt.toISOString(),
  };
}

function traceId(): string {
  return getRequestContext()?.traceId ?? "";
}
