import "@fastify/multipart";
import {
  AppError,
  type AppServer,
  type ByteRange,
  type ObjectStream,
} from "@corekg/framework";
import { storageUploadQuerySchema } from "@corekg/contracts";
import type { CatalogAsset } from "@corekg/catalog";
import type { AuthorizerPrincipal, SensitivityGate } from "@corekg/permission";
import type { FastifyRequest } from "fastify";
import { isDerivativeKind, type MediaDerivative, type StorageFile } from "../domain/storage.js";
import type { FileService } from "../application/file-service.js";

export interface StorageAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): AuthorizerPrincipal;
}

export interface StorageSpacesLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

export interface StorageAuthorizerLike {
  require(input: {
    principal: AuthorizerPrincipal;
    action: "read" | "write";
    resourceType: "space";
    resourceId: number;
    namespaceId?: number;
  }): Promise<void>;
}

export interface StorageRoutesDeps {
  service: FileService;
  authenticator: StorageAuthenticator;
  spaces: StorageSpacesLike;
  authorizer: StorageAuthorizerLike;
  sensitivity: SensitivityGate;
  maxUploadBytes: number;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError => new AppError("not_found", 404, "not_found");
const tooLarge = (): AppError => new AppError("file_too_large", 413, "file_too_large");
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** Public shapes are built field-by-field so storage_uri can never leak. */
function fileDto(file: StorageFile): Record<string, unknown> {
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

function derivativeDto(derivative: MediaDerivative): Record<string, unknown> {
  return {
    id: derivative.publicId,
    file_id: derivative.filePublicId,
    derivative_kind: derivative.derivativeKind,
    mime_type: derivative.mimeType,
    size_bytes: derivative.sizeBytes,
    sensitivity: derivative.sensitivity,
    status: derivative.status,
    created_at: derivative.createdAt.toISOString(),
  };
}

function assetDto(asset: CatalogAsset, namespacePublicId: string | undefined): Record<string, unknown> {
  return {
    id: asset.publicId,
    namespace_id: namespacePublicId ?? null,
    asset_type: asset.assetType,
    owner_module: asset.ownerModule,
    owner_key: asset.ownerKey,
    display_name: asset.displayName,
    description: asset.description ?? null,
    sensitivity: asset.sensitivity,
    retention_class: asset.retentionClass,
    status: asset.status,
    created_at: asset.createdAt.toISOString(),
    updated_at: asset.updatedAt.toISOString(),
  };
}

type RangeDecision =
  | { mode: "full" }
  | { mode: "range"; start: number; end: number }
  | { mode: "invalid" }
  | { mode: "unsatisfiable" };

// shortcut: v1 supports one byte-range per request; a multi-range header is
// rejected as invalid. Split into per-range responses if clients need it.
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

/**
 * Pulls the first file part without buffering it; the returned body streams
 * chunks to the object storage and fails with 413 once maxBytes is exceeded.
 * The remaining parts are drained afterwards only to reject extra files.
 */
async function readUpload(request: FastifyRequest, maxBytes: number): Promise<UploadStream> {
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
        if (size > maxBytes) throw tooLarge();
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

export function registerStorageRoutes(app: AppServer, deps: StorageRoutesDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const resolveNamespace = async (request: FastifyRequest): Promise<{ principal: AuthorizerPrincipal; namespaceId: number }> => {
    const principal = principalOf(request);
    const { ns } = request.params as { ns: string };
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [ns]);
    if (namespaceId === undefined) throw notFound();
    return { principal, namespaceId };
  };

  const guardNamespace = async (
    request: FastifyRequest,
    action: "read" | "write",
  ): Promise<{ principal: AuthorizerPrincipal; namespaceId: number }> => {
    const scope = await resolveNamespace(request);
    await deps.authorizer.require({
      principal: scope.principal,
      action,
      resourceType: "space",
      resourceId: scope.namespaceId,
      namespaceId: scope.namespaceId,
    });
    return scope;
  };

  const fileScope = async (request: FastifyRequest, action: "read" | "write") => {
    const { principal, namespaceId } = await guardNamespace(request, action);
    const { id } = request.params as { id: string };
    return { principal, namespaceId, scope: { orgId: principal.orgId, namespaceId, publicId: id } };
  };

  const gateFile = async (
    principal: AuthorizerPrincipal,
    namespaceId: number,
    file: StorageFile,
  ): Promise<void> => {
    await deps.sensitivity.requireRead({
      principal,
      namespaceId,
      sensitivity: file.sensitivity,
      resourceType: "file",
      resourceId: file.id,
    });
  };

  app.post("/v3/namespaces/:ns/files", { preHandler: authenticate }, async (request, reply) => {
    const { principal, namespaceId } = await guardNamespace(request, "write");
    const parsed = storageUploadQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) throw invalid("invalid_request");
    const sensitivity = parsed.data.sensitivity ?? "internal";
    // Writers may store confidential (they can read it back); restricted needs
    // sys_admin because no allow-list entry can exist for a file not yet created.
    if (sensitivity === "restricted" && principal.sysRole !== "sys_admin") {
      throw new AppError("permission_denied", 403, "restricted_requires_sys_admin");
    }
    const upload = await readUpload(request, deps.maxUploadBytes);
    const file = await deps.service.putFile({
      orgId: principal.orgId,
      namespaceId,
      ownerKind: "platform",
      ownerKey: "api",
      purpose: parsed.data.purpose,
      filename: upload.filename,
      contentType: upload.mimeType,
      mediaKind: parsed.data.media_kind,
      body: upload.body,
      sensitivity,
      ...(parsed.data.retention_class === undefined
        ? {}
        : { retentionClass: parsed.data.retention_class }),
      createdBy: principal.userId,
    });
    return reply.status(201).send(fileDto(file));
  });

  app.get("/v3/namespaces/:ns/files", { preHandler: authenticate }, async (request) => {
    const { principal, namespaceId } = await guardNamespace(request, "read");
    const { limit, offset } = parsePagination((request.query ?? {}) as Record<string, unknown>);
    const scope = await deps.sensitivity.readScope({ principal, namespaceId, action: "read" });
    const files = await deps.service.listFiles({
      orgId: principal.orgId,
      namespaceId,
      sensitivityLevels: scope.levels,
      restrictedAllowIds: scope.restrictedAllowIds,
      limit,
      offset,
    });
    return { items: files.map(fileDto), limit, offset };
  });

  app.get(
    "/v3/namespaces/:ns/files/:id/download",
    { preHandler: authenticate },
    async (request, reply) => {
      const { principal, namespaceId, scope } = await fileScope(request, "read");
      const file = await deps.service.getFile(scope);
      await gateFile(principal, namespaceId, file);
      const range = parseRange(request.headers.range, file.sizeBytes);
      if (range.mode === "invalid") throw invalid("invalid_range");
      if (range.mode === "unsatisfiable") {
        reply.header("content-range", `bytes */${file.sizeBytes}`);
        throw new AppError("range_not_satisfiable", 416, "range_not_satisfiable");
      }
      const byteRange: ByteRange | undefined =
        range.mode === "range" ? { start: range.start, end: range.end } : undefined;
      const stream: ObjectStream = await deps.service.open(scope, byteRange);
      reply
        .header("accept-ranges", "bytes")
        .header("content-disposition", `attachment; filename="${file.filename.replace(/["\\\r\n]/g, "_")}"`)
        .header("content-length", String(stream.size));
      if (stream.range !== undefined) {
        reply
          .status(206)
          .header(
            "content-range",
            `bytes ${stream.range.start}-${stream.range.end}/${stream.range.total}`,
          );
      }
      return reply.type(stream.contentType).send(stream.body);
    },
  );

  app.delete(
    "/v3/namespaces/:ns/files/:id",
    { preHandler: authenticate },
    async (request, reply) => {
      const { principal, namespaceId, scope } = await fileScope(request, "write");
      const file = await deps.service.getFile(scope);
      await gateFile(principal, namespaceId, file);
      await deps.service.softDelete(scope);
      return reply.status(204).send();
    },
  );

  app.post(
    "/v3/namespaces/:ns/files/:id/derivatives",
    { preHandler: authenticate },
    async (request, reply) => {
      const { principal, namespaceId, scope } = await fileScope(request, "write");
      const query = (request.query ?? {}) as Record<string, unknown>;
      const derivativeKind = String(query.derivative_kind ?? "");
      if (!isDerivativeKind(derivativeKind)) throw invalid("invalid_derivative_kind");
      const file = await deps.service.getFile(scope);
      await gateFile(principal, namespaceId, file);
      const upload = await readUpload(request, deps.maxUploadBytes);
      const mimeType =
        typeof query.mime_type === "string" && query.mime_type !== ""
          ? query.mime_type
          : upload.mimeType;
      if (mimeType === "") throw invalid("mime_type_required");
      const derivative = await deps.service.registerDerivative({
        orgId: principal.orgId,
        namespaceId,
        filePublicId: file.publicId,
        derivativeKind,
        body: upload.body,
        mimeType,
        createdBy: principal.userId,
      });
      return reply.status(201).send(derivativeDto(derivative));
    },
  );

  app.get(
    "/v3/namespaces/:ns/files/:id/derivatives",
    { preHandler: authenticate },
    async (request) => {
      const { principal, namespaceId, scope } = await fileScope(request, "read");
      const file = await deps.service.getFile(scope);
      await gateFile(principal, namespaceId, file);
      const derivatives = await deps.service.listDerivatives(scope);
      return { items: derivatives.map(derivativeDto) };
    },
  );

  app.post(
    "/v3/namespaces/:ns/file-bundles",
    { preHandler: authenticate },
    async (request, reply) => {
      const { principal, namespaceId } = await guardNamespace(request, "write");
      const body = (request.body ?? {}) as Record<string, unknown>;
      const displayName =
        typeof body.display_name === "string" &&
        body.display_name.length > 0 &&
        body.display_name.length <= 255
          ? body.display_name
          : undefined;
      const filePublicIds =
        Array.isArray(body.file_public_ids) &&
        body.file_public_ids.length > 0 &&
        body.file_public_ids.length <= 200 &&
        body.file_public_ids.every((id) => typeof id === "string" && id.length > 0)
          ? (body.file_public_ids as string[])
          : undefined;
      if (displayName === undefined || filePublicIds === undefined) {
        throw invalid("invalid_request");
      }
      const asset = await deps.service.registerBundle({
        orgId: principal.orgId,
        namespaceId,
        displayName,
        filePublicIds,
        createdBy: principal.userId,
      });
      const publicIds = await deps.spaces.publicIds(principal.orgId, [asset.namespaceId]);
      return reply.status(201).send(assetDto(asset, publicIds.get(asset.namespaceId)));
    },
  );
}
