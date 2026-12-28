import { basename, extname } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppServer } from "@corekg/framework";
import type { ChatService } from "@corekg/chat";
import type {
  AuthorizerLike,
  Document,
  DocumentAuthenticator,
  DocumentPrincipal,
  DocumentService,
} from "@corekg/document";
import type { LegacyMappingRepository } from "@corekg/gateway";
import type { RetrievalItem, RetrievalService } from "@corekg/retrieval";
import "@fastify/multipart";
import {
  legacyFailure,
  legacySuccess,
  markDeprecated,
  requestOf,
} from "./envelope.js";

export interface LegacyRouteDeps {
  /** Methods enabled by config; a disabled one answers 501. */
  enabled: Set<string>;
  sunset: string;
  retrieval: RetrievalService;
  documents: DocumentService;
  chat: ChatService;
  mappings: LegacyMappingRepository;
  authenticator: DocumentAuthenticator;
  authorizer: AuthorizerLike;
}

const LEGACY_TYPES = {
  forest: "forest",
  file: "file",
  node: "node",
  chat: "chat",
} as const;

/** A legacy-visible failure; the route wrapper turns it into an envelope. */
class LegacyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Handler = (
  principal: DocumentPrincipal,
  request: Record<string, unknown>,
  raw: FastifyRequest,
  reply: FastifyReply,
) => Promise<unknown>;

export function registerLegacyRoutes(app: AppServer, deps: LegacyRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const resolveNamespace = async (
    principal: DocumentPrincipal,
    legacyId: number,
  ): Promise<number> => {
    const namespaceId = await deps.mappings.findLegacyId(
      LEGACY_TYPES.forest,
      String(legacyId),
      principal.orgId,
    );
    if (namespaceId === undefined) {
      throw new LegacyError(404, "legacy_mapping_not_found");
    }
    return namespaceId;
  };

  const reverseFileId = async (principal: DocumentPrincipal, documentId: number) => {
    const legacyId = await deps.mappings.findLegacyIdOf(
      LEGACY_TYPES.file,
      principal.orgId,
      documentId,
    );
    return legacyId === undefined ? 0 : Number(legacyId);
  };

  const search: Handler = async (principal, request) => {
    const query = stringOf(request.query);
    const forestIds = numbersOf(request.forest_ids ?? request.forest_id);
    if (forestIds.length !== 1) {
      throw new LegacyError(400, "keapi_invalid_forest_ids");
    }
    if (query === undefined) {
      throw new LegacyError(400, "keapi_empty_query");
    }
    const [legalForestId] = forestIds;
    const namespaceId = await resolveNamespace(principal, legalForestId!);
    const subject = retrievalSubject(principal);
    const result = await deps.retrieval.query({
      orgId: principal.orgId,
      namespaceId,
      query,
      aclSubject: subject,
    });
    const forestByNamespace = new Map([[namespaceId, legalForestId!]]);

    const docSearchResult = (
      await Promise.all(
        result.items.map(async (item) =>
          item.kind !== "passage"
            ? null
            : {
                forest_file_id: await reverseFileId(principal, item.documentId),
                forest_id: forestByNamespace.get(item.namespaceId) ?? 0,
                file_name: item.documentPublicId,
                created_at: item.createdAt?.toISOString() ?? null,
                _score: item.scores.final,
                highlights: searchHighlights(item),
              },
        ),
      )
    ).filter((item) => item !== null);

    return legacySuccess({
      doc_search_result: docSearchResult,
      image_search_result: [],
      video_search_result: [],
    });
  };

  const listFile: Handler = async (principal, request) => {
    const legacyForestId = integerOf(request.forest_id);
    if (legacyForestId === undefined || legacyForestId <= 0) {
      throw new LegacyError(400, "keapi_invalid_forest_id");
    }
    const namespaceId = await resolveNamespace(principal, legacyForestId);
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });

    const offset = Math.max(integerOf(request.offset) ?? 0, 0);
    const limit = clamp(integerOf(request.limit) ?? 20, 1, 100);
    const parentId = await resolveParent(principal, request.parent_id);
    const documents = await deps.documents.list(namespaceId, {
      parentId,
      limit: Math.min(offset + limit, 200),
    });
    const page = documents.slice(offset, offset + limit);
    const data = await Promise.all(
      page.map((document) => fileItem(principal, document, legacyForestId)),
    );

    return legacySuccess({
      total: offset + page.length,
      offset,
      limit,
      data,
    });
  };

  const uploadFile: Handler = async (principal, _request, raw) => {
    const { fields, file } = await readMultipart(raw);
    const legacyForestId = Number(fields.forest_id);
    if (!Number.isInteger(legacyForestId) || legacyForestId <= 0) {
      throw new LegacyError(400, "keapi_invalid_forest_id");
    }
    const namespaceId = await resolveNamespace(principal, legacyForestId);
    await deps.authorizer.require({
      principal,
      action: "write",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    const parentId = await resolveParent(principal, fields.parent_id);
    const result = await deps.documents.create({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      parentId,
      title: basename(file.name),
      fileName: file.name,
      mimeType: file.mimeType,
      body: file.body,
    });

    const legacyId = String(result.document.id);
    await deps.mappings.saveLegacyId(
      LEGACY_TYPES.file,
      legacyId,
      result.document.id,
      principal.orgId,
    );
    return legacySuccess({ forest_file_id: Number(legacyId) });
  };

  const createChat: Handler = async (principal, request) => {
    const forestIds = numbersOf(request.forest_id ?? request.forest_ids);
    const fileIds = numbersOf(request.forest_file_id ?? request.forest_file_ids);
    if (forestIds.length === 0 && fileIds.length === 0) {
      throw new LegacyError(400, "keapi_chat_scope_required");
    }
    const namespaceIds = new Set<number>();
    for (const legacyId of forestIds) {
      namespaceIds.add(await resolveNamespace(principal, legacyId));
    }
    for (const legacyId of fileIds) {
      const documentId = await deps.mappings.findLegacyId(
        LEGACY_TYPES.file,
        String(legacyId),
        principal.orgId,
      );
      if (documentId === undefined) {
        throw new LegacyError(404, "legacy_mapping_not_found");
      }
      const document = await deps.documents.getById(principal.orgId, documentId);
      namespaceIds.add(document.namespaceId);
    }
    if (namespaceIds.size !== 1) {
      throw new LegacyError(400, "keapi_chat_scope_required");
    }
    const [namespaceId] = [...namespaceIds];
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "space",
      resourceId: namespaceId!,
      namespaceId: namespaceId!,
    });

    const name = stringOf(request.name);
    const session = await deps.chat.createSession({
      orgId: principal.orgId,
      userId: principal.userId,
      namespaceId: namespaceId!,
      mode: "forest",
      ...(name === undefined ? {} : { title: name }),
    });
    await deps.mappings.saveLegacyId(
      LEGACY_TYPES.chat,
      String(session.id),
      session.id,
      principal.orgId,
    );

    return legacySuccess({
      session_id: session.id,
      name: session.title,
      forest_file_id: fileIds,
      forest_id: forestIds,
      model_name: "",
      created_at: session.createdAt.toISOString(),
    });
  };

  const resolveParent = async (
    principal: DocumentPrincipal,
    value: unknown,
  ): Promise<number | null> => {
    const legacyId = integerOf(value);
    if (legacyId === undefined || legacyId <= 0) return null;
    const nodeId = await deps.mappings.findLegacyId(
      LEGACY_TYPES.node,
      String(legacyId),
      principal.orgId,
    );
    if (nodeId === undefined) {
      throw new LegacyError(404, "legacy_mapping_not_found");
    }
    return nodeId;
  };

  const fileItem = async (
    principal: DocumentPrincipal,
    document: Document,
    legacyForestId: number,
  ): Promise<Record<string, unknown>> => ({
    forest_file_id: await reverseFileId(principal, document.id),
    forest_id: legacyForestId,
    is_dir: 0,
    parent_id: 0,
    name: document.title,
    size: 0,
    ext: extname(document.title).replace(/^\./, ""),
    file_status: document.status,
    created_at: document.createdAt.toISOString(),
  });

  const handlers: Record<string, Handler> = {
    Search: search,
    ListFile: listFile,
    UploadFile: uploadFile,
    CreateChat: createChat,
  };

  for (const [method, handler] of Object.entries(handlers)) {
    app.post(`/v3/keapi.${method}`, { preHandler: authenticate }, async (request, reply) => {
      markDeprecated(reply, deps.sunset);
      if (!deps.enabled.has(method)) {
        return legacyFailure(reply, 501, "legacy_endpoint_disabled");
      }
      try {
        return await handler(principalOf(request), requestOf(request.body), request, reply);
      } catch (error) {
        if (error instanceof LegacyError) {
          return legacyFailure(reply, error.status, error.message);
        }
        throw error;
      }
    });
  }
}

function retrievalSubject(principal: DocumentPrincipal): { type: "user" | "api_key"; id: number } {
  if (principal.kind === "api_key") {
    if (principal.apiKeyId === undefined) {
      throw new LegacyError(401, "unauthenticated");
    }
    return { type: "api_key", id: principal.apiKeyId };
  }
  return { type: "user", id: principal.userId };
}

function searchHighlights(item: RetrievalItem): Array<{ description: string; _score: number }> {
  return [{ description: item.content, _score: item.scores.final }];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function integerOf(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function numbersOf(value: unknown): number[] {
  const values = Array.isArray(value) ? value : [value];
  return values
    .map((item) => integerOf(item))
    .filter((item): item is number => item !== undefined && item > 0);
}

async function readMultipart(
  request: FastifyRequest,
): Promise<{
  file: { name: string; mimeType: string; body: Buffer };
  fields: Record<string, string>;
}> {
  const fields: Record<string, string> = {};
  let file: { name: string; mimeType: string; body: Buffer } | undefined;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (file !== undefined) {
        throw new LegacyError(400, "multiple_files");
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
    throw new LegacyError(400, "file_required");
  }
  return { file, fields };
}
