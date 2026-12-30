import {
  chatCompletionSchema,
  type ChatCompletionResponse,
  type ChatReferenceResponse,
} from "@corekg/contracts";
import type { ExcelSheetRef } from "@corekg/context";
import { AppError, createId, getRequestContext, type AppServer } from "@corekg/framework";
import type { FastifyReply } from "fastify";
import type { ChatReference } from "../domain/message.js";
import type { ChatService } from "../application/chat-service.js";
import type { ChatPrincipal, ChatRouteDeps } from "./chat.routes.js";

export type OpenAiRouteDeps = Pick<
  ChatRouteDeps,
  "service" | "authenticator" | "spaces" | "authorizer" | "tables"
>;

/** `POST /v3/chat/completions` for OpenAI clients; org comes from the credential. */
export function registerOpenAiRoutes(app: AppServer, deps: OpenAiRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/chat/completions", { preHandler: authenticate }, async (request, reply) => {
    const parsed = chatCompletionSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError("invalid_argument", 400, "invalid_request");
    }
    const lastUser = [...parsed.data.messages].reverse().find((message) => message.role === "user");
    if (lastUser === undefined) {
      throw new AppError("invalid_argument", 400, "user_message_required");
    }
    const principal = principalOf(request);
    const body = parsed.data;
    const namespaceId =
      body.namespace_id === undefined
        ? undefined
        : (
            await deps.spaces.resolve(principal.orgId, [body.namespace_id])
          )[0];
    if (namespaceId !== undefined) {
      await deps.authorizer.require({
        principal,
        action: "read",
        resourceType: "space",
        resourceId: namespaceId,
        namespaceId,
      });
    }

    // No namespace scope means there is nothing to retrieve: answer directly.
    const mode = namespaceId === undefined ? "direct" : (body.mode ?? "forest");
    const sheets =
      mode === "excel"
        ? await excelSheets(deps, principal, namespaceId, body.sheet_public_ids)
        : undefined;
    const input = {
      orgId: principal.orgId,
      subjectId: principal.kind === "api_key" ? (principal.apiKeyId ?? 0) : principal.userId,
      subjectType: principal.kind,
      ...(namespaceId === undefined ? {} : { namespaceId }),
      question: lastUser.content,
      mode,
      ...(sheets === undefined ? {} : { sheets }),
    };
    const model = body.model ?? "corekg";

    if (body.stream !== true) {
      const result = await deps.service.answerOnce(input);
      const response: ChatCompletionResponse = {
        id: `chatcmpl-${createId()}`,
        object: "chat.completion",
        model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: result.content },
            finish_reason: "stop",
          },
        ],
        references: result.references.map(referenceResponse),
        degraded: result.degraded,
        usage: {
          prompt_tokens: result.tokensIn,
          completion_tokens: result.tokensOut,
          total_tokens: result.tokensIn + result.tokensOut,
        },
        trace_id: traceId(),
      };
      return response;
    }
    return streamCompletion(reply, deps.service, input, model);
  });
}

async function streamCompletion(
  reply: FastifyReply,
  service: ChatService,
  input: Parameters<ChatService["answerOnce"]>[0],
  model: string,
): Promise<FastifyReply> {
  const id = `chatcmpl-${createId()}`;
  const created = Math.floor(Date.now() / 1000);
  const events = service.answerOnceStream(input);
  const iterator = events[Symbol.asyncIterator]();
  // Prime first so 429/501 stay normal JSON responses.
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
    const references: ChatReference[] = [];
    let final: { degraded: string[]; tokensIn: number; tokensOut: number } | undefined;
    while (!next.done) {
      const event = next.value;
      if (event.type === "delta") {
        writeSse(reply, chunkOf(id, created, model, event.content));
      } else if (event.type === "references") {
        references.push(...event.references);
      } else {
        final = event;
      }
      next = await iterator.next();
    }
    writeSse(reply, {
      ...chunkOf(id, created, model, ""),
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      references: references.map(referenceResponse),
      degraded: final?.degraded ?? [],
      usage: {
        prompt_tokens: final?.tokensIn ?? 0,
        completion_tokens: final?.tokensOut ?? 0,
      },
    });
    reply.raw.write("data: [DONE]\n\n");
  } finally {
    await iterator.return?.(undefined);
    if (!reply.raw.writableEnded) {
      reply.raw.end();
    }
  }
  return reply;
}

function chunkOf(id: string, created: number, model: string, content: string) {
  return {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta: content === "" ? {} : { content }, finish_reason: null }],
  };
}

function writeSse(reply: FastifyReply, data: unknown): void {
  reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
}

async function excelSheets(
  deps: OpenAiRouteDeps,
  principal: ChatPrincipal,
  namespaceId: number | undefined,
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
    if (namespaceId === undefined || sheet.namespaceId !== namespaceId) {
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

function referenceResponse(reference: ChatReference): ChatReferenceResponse {
  if (reference.kind === "qa") {
    return {
      kind: "qa",
      ref_public_id: reference.refPublicId,
      type: reference.type,
      page: reference.page,
      block_id: reference.blockId,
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
  };
}

function traceId(): string {
  return getRequestContext()?.traceId ?? "";
}
