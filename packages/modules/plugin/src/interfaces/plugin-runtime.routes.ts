import { Readable } from "node:stream";
import "@fastify/multipart";
import { AppError, type AppServer } from "@corekg/framework";
import {
  MEDIA_KINDS,
  SENSITIVITY_LEVELS,
  pluginCollectionCreateSchema,
  pluginQuerySourceCapabilitySchema,
  pluginRecordQuerySchema,
  pluginRecordWriteSchema,
} from "@corekg/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PluginRuntimeAuthenticator } from "../application/plugin-runtime-auth.js";
import type { PluginServiceRegistry } from "../application/plugin-service-registry.js";
import type {
  PluginRuntimeStoragePort,
  RuntimeFile,
} from "../application/plugin-runtime-storage.js";
import type { PluginRuntimePrincipal, PluginRuntimeScope } from "../domain/plugin-service.js";

export interface PluginRuntimeRouteDeps {
  runtimeAuth: PluginRuntimeAuthenticator;
  storagePlugin: PluginRuntimeStoragePort;
  querySources: Pick<
    PluginServiceRegistry,
    "putQuerySource" | "deleteQuerySource" | "listQuerySources"
  >;
}

const PREFIX = "/v3/plugin-runtime/v1/namespaces/:ns";
/** Mirrors the plugin default file quota; multipart caps uploads at this size. */
export const RUNTIME_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const tooLarge = (): AppError => new AppError("file_too_large", 413, "file_too_large");
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// Fastify preHandlers have no return channel, so the authenticated principal is
// parked per request here; handlers read it back through principalOf().
const principals = new WeakMap<FastifyRequest, PluginRuntimePrincipal>();

/** Public shapes are built field-by-field so storage_uri/internal ids cannot leak. */
function fileDto(file: RuntimeFile): Record<string, unknown> {
  return {
    id: file.publicId,
    filename: file.filename,
    mime_type: file.mimeType,
    media_kind: file.mediaKind,
    size_bytes: file.sizeBytes,
    sensitivity: file.sensitivity,
    status: file.status,
    created_at: file.createdAt.toISOString(),
  };
}

type RangeDecision =
  | { mode: "full" }
  | { mode: "range"; start: number; end: number }
  | { mode: "invalid" }
  | { mode: "unsatisfiable" };

// shortcut: v1 supports one byte-range per request; a multi-range header is
// rejected as invalid. Same semantics as the storage routes.
function parseRange(header: string | undefined, size: number): RangeDecision {
  if (header === undefined || header === "") return { mode: "full" };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (match === null || (match[1] === "" && match[2] === "")) return { mode: "invalid" };
  if (size === 0) return { mode: "unsatisfiable" };
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (suffix === 0) return { mode: "unsatisfiable" };
    return { mode: "range", start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  if (start >= size) return { mode: "unsatisfiable" };
  const end = match[2] === "" ? size - 1 : Number(match[2]);
  if (end < start) return { mode: "invalid" };
  return { mode: "range", start, end: Math.min(end, size - 1) };
}

function mapMultipartError(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const record = error as { code?: string; statusCode?: number };
  if (record.code === "FST_FILES_LIMIT") return invalid("multiple_files");
  if (record.code === "FST_REQ_FILE_TOO_LARGE" || record.statusCode === 413) return tooLarge();
  if (record.code === "FST_PARTS_LIMIT" || record.code === "FST_FIELDS_LIMIT") {
    return invalid("too_many_parts");
  }
  if (record.statusCode !== undefined && record.statusCode < 500) {
    return invalid("invalid_multipart");
  }
  return error;
}

interface UploadStream {
  filename: string;
  mimeType: string;
  body: AsyncIterable<Uint8Array>;
}

/** First file part only, streamed without buffering; extra files are rejected. */
async function readUpload(request: FastifyRequest): Promise<UploadStream> {
  const iterator = (() => {
    try {
      return request.parts()[Symbol.asyncIterator]();
    } catch (error) {
      throw mapMultipartError(error);
    }
  })();
  let filename = "";
  let mimeType = "";
  let part: (AsyncIterable<Uint8Array> & { truncated?: boolean }) | undefined;
  for (;;) {
    try {
      const next = await iterator.next();
      if (next.done === true) break;
      const value = next.value;
      if (value.type === "file") {
        filename = value.filename ?? "";
        mimeType = value.mimetype ?? "";
        part = value.file as unknown as AsyncIterable<Uint8Array> & { truncated?: boolean };
        break;
      }
    } catch (error) {
      throw mapMultipartError(error);
    }
  }
  if (part === undefined) throw invalid("file_required");
  if (filename === "") throw invalid("filename_required");
  const fileStream = part;

  async function* body(): AsyncGenerator<Uint8Array> {
    let size = 0;
    try {
      for await (const chunk of fileStream) {
        size += chunk.byteLength;
        if (size > RUNTIME_MAX_UPLOAD_BYTES) throw tooLarge();
        yield chunk;
      }
      if (fileStream.truncated === true) throw tooLarge();
      for (;;) {
        const next = await iterator.next();
        if (next.done === true) break;
        if (next.value.type === "file") throw invalid("multiple_files");
      }
    } catch (error) {
      throw mapMultipartError(error);
    }
  }
  return { filename, mimeType, body: body() };
}

function parsePagination(query: Record<string, unknown>): { limit: number; offset: number } {
  let limit = DEFAULT_LIMIT;
  let offset = 0;
  if (query.limit !== undefined && query.limit !== "") {
    limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw invalid("invalid_request");
  }
  if (query.offset !== undefined && query.offset !== "") {
    offset = Number(query.offset);
    if (!Number.isInteger(offset) || offset < 0) throw invalid("invalid_request");
  }
  return { limit, offset };
}

const inList = (list: readonly string[], value: string): boolean => list.includes(value);

function optionalQuery(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key];
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") throw invalid("invalid_request");
  return value;
}

function uploadOptions(query: Record<string, unknown>): {
  purpose: string;
  mediaKind: string;
  sensitivity: string;
} {
  // purpose is re-validated for safe path segments by the storage service.
  const purpose = optionalQuery(query, "purpose") ?? "plugin";
  if (purpose.length > 64) throw invalid("invalid_request");
  const mediaKind = optionalQuery(query, "media_kind") ?? "other";
  if (!inList(MEDIA_KINDS as readonly string[], mediaKind)) throw invalid("invalid_request");
  const sensitivity = optionalQuery(query, "sensitivity") ?? "internal";
  if (!inList(SENSITIVITY_LEVELS as readonly string[], sensitivity)) throw invalid("invalid_request");
  return { purpose, mediaKind, sensitivity };
}

export function registerPluginRuntimeRoutes(app: AppServer, deps: PluginRuntimeRouteDeps): void {
  const authHook = async (request: FastifyRequest): Promise<void> => {
    principals.set(request, await deps.runtimeAuth.authenticate(request));
  };
  const principalOf = (request: FastifyRequest): PluginRuntimePrincipal => {
    const principal = principals.get(request);
    if (principal === undefined) throw new AppError("unauthenticated", 401, "unauthenticated");
    return principal;
  };
  const scoped = (scope: PluginRuntimeScope) => async (request: FastifyRequest): Promise<void> => {
    await deps.runtimeAuth.requireScope(principalOf(request), scope);
  };
  const guard = (scope: PluginRuntimeScope) => ({ preHandler: [authHook, scoped(scope)] });

  app.post(`${PREFIX}/files`, guard("storage:write"), async (request, reply) => {
    const principal = principalOf(request);
    const options = uploadOptions((request.query ?? {}) as Record<string, unknown>);
    const upload = await readUpload(request);
    const file = await deps.storagePlugin.putPluginFile(principal, {
      filename: upload.filename,
      contentType: upload.mimeType,
      mediaKind: options.mediaKind,
      body: upload.body,
      purpose: options.purpose,
      sensitivity: options.sensitivity,
    });
    return reply.status(201).send(fileDto(file));
  });

  app.get(`${PREFIX}/files`, guard("storage:read"), async (request) => {
    const principal = principalOf(request);
    const { limit, offset } = parsePagination((request.query ?? {}) as Record<string, unknown>);
    const files = await deps.storagePlugin.listPluginFiles(principal, { limit, offset });
    return { items: files.map(fileDto), limit, offset };
  });

  app.get(`${PREFIX}/files/:id/download`, guard("storage:read"), async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const file = await deps.storagePlugin.getPluginFile(principal, id);
    const range = parseRange(request.headers.range, file.sizeBytes);
    if (range.mode === "invalid") throw invalid("invalid_range");
    if (range.mode === "unsatisfiable") {
      reply.header("content-range", `bytes */${file.sizeBytes}`);
      throw new AppError("range_not_satisfiable", 416, "range_not_satisfiable");
    }
    const byteRange = range.mode === "range" ? { start: range.start, end: range.end } : undefined;
    const stream = await deps.storagePlugin.openPluginFile(principal, id, byteRange);
    reply
      .header("accept-ranges", "bytes")
      .header(
        "content-disposition",
        `attachment; filename="${file.filename.replace(/["\\\r\n]/g, "_")}"`,
      )
      .header("content-length", String(stream.size));
    if (stream.range !== undefined) {
      reply
        .status(206)
        .header(
          "content-range",
          `bytes ${stream.range.start}-${stream.range.end}/${stream.range.total}`,
        );
    }
    // Fastify streams strings/streams; object-storage bodies are async iterables.
    return reply.type(stream.contentType).send(Readable.from(stream.body));
  });

  app.delete(`${PREFIX}/files/:id`, guard("storage:write"), async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    await deps.storagePlugin.deletePluginFile(principal, id);
    return { id, deleted: true };
  });

  const collectionDto = (
    row: Awaited<ReturnType<PluginRuntimeStoragePort["createCollection"]>>,
    quota: { maxBytes: number; maxRecords: number },
  ): Record<string, unknown> => ({
    id: row.publicId,
    name: row.name,
    indexed_fields: row.indexedFields,
    quota_records: row.quotaRecords ?? quota.maxRecords,
    quota_bytes: row.quotaBytes ?? quota.maxBytes,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  });

  app.post(`${PREFIX}/collections`, guard("storage:write"), async (request, reply) => {
    const principal = principalOf(request);
    const parsed = pluginCollectionCreateSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    const row = await deps.storagePlugin.createCollection(principal, parsed.data);
    const quota = await deps.storagePlugin.getQuota(
      principal.orgId,
      principal.namespaceId,
      principal.pluginKey,
    );
    return reply.status(201).send(collectionDto(row, quota));
  });

  app.get(`${PREFIX}/collections`, guard("storage:read"), async (request) => {
    const principal = principalOf(request);
    const rows = await deps.storagePlugin.listCollections(principal);
    const quota = await deps.storagePlugin.getQuota(
      principal.orgId,
      principal.namespaceId,
      principal.pluginKey,
    );
    return { items: rows.map((row) => collectionDto(row, quota)) };
  });

  app.delete(`${PREFIX}/collections/:id`, guard("storage:write"), async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    await deps.storagePlugin.deleteCollection(principal, id);
    return { id, deleted: true };
  });

  const recordDto = (
    row: Awaited<ReturnType<PluginRuntimeStoragePort["putRecord"]>>,
    collectionId: string,
  ): Record<string, unknown> => ({
    id: row.publicId,
    collection_id: collectionId,
    data: row.data,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  });

  const writeRecord = (update: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = principalOf(request);
    const { id, recordId } = request.params as { id: string; recordId?: string };
    const parsed = pluginRecordWriteSchema.safeParse(request.body ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    const row = await deps.storagePlugin.putRecord(principal, id, update ? recordId : undefined, parsed.data.data);
    const dto = recordDto(row, id);
    return update ? dto : reply.status(201).send(dto);
  };

  app.post(`${PREFIX}/collections/:id/records`, guard("storage:write"), writeRecord(false));
  app.put(`${PREFIX}/collections/:id/records/:recordId`, guard("storage:write"), writeRecord(true));

  app.post(`${PREFIX}/collections/:id/records/query`, guard("storage:read"), async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const parsed = pluginRecordQuerySchema.safeParse(request.body ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    const result = await deps.storagePlugin.queryRecords(principal, id, parsed.data);
    return {
      items: result.items.map((row) => recordDto(row, id)),
      limit: result.limit,
      offset: result.offset,
      next_offset: result.nextOffset,
    };
  });

  app.delete(`${PREFIX}/collections/:id/records/:recordId`, guard("storage:write"), async (request) => {
    const principal = principalOf(request);
    const { id, recordId } = request.params as { id: string; recordId: string };
    await deps.storagePlugin.deleteRecord(principal, id, recordId);
    return { id: recordId, deleted: true };
  });

  app.put(`${PREFIX}/query-sources/:name`, guard("query:register"), async (request) => {
    const principal = principalOf(request);
    const { name } = request.params as { name: string };
    const parsed = pluginQuerySourceCapabilitySchema.safeParse(request.body ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    if (parsed.data.name !== name) throw invalid("query_source_name_mismatch");
    await deps.querySources.putQuerySource({
      orgId: principal.orgId,
      namespaceId: principal.namespaceId,
      pluginKey: principal.pluginKey,
      name,
      capability: parsed.data,
      actorId: null,
      tokenId: principal.tokenId,
    });
    return parsed.data;
  });

  app.get(`${PREFIX}/query-sources`, guard("storage:read"), async (request) => {
    const principal = principalOf(request);
    const items = await deps.querySources.listQuerySources({
      orgId: principal.orgId,
      namespaceId: principal.namespaceId,
      pluginKey: principal.pluginKey,
    });
    return { items };
  });

  app.delete(`${PREFIX}/query-sources/:name`, guard("query:register"), async (request) => {
    const principal = principalOf(request);
    const { name } = request.params as { name: string };
    await deps.querySources.deleteQuerySource({
      orgId: principal.orgId,
      namespaceId: principal.namespaceId,
      pluginKey: principal.pluginKey,
      name,
      actorId: null,
      tokenId: principal.tokenId,
    });
    return { removed: true };
  });
}
