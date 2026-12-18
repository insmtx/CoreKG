import "@fastify/multipart";
import {
  lexiconBulkCreateSchema,
  lexiconCreateSchema,
  lexiconImportPreviewSchema,
  lexiconUpdateSchema,
  type LexiconBulkCreateResponse,
  type LexiconEntryResponse,
  type LexiconListResponse,
} from "@corekg/contracts";
import {
  AppError,
  allowAllPluginGate,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import {
  LEXICON_IMPORT_MAX_FILE_BYTES,
  type LexiconImportService,
} from "../application/lexicon-import-service.js";
import type { LexiconService } from "../application/lexicon-service.js";
import type { LexiconKind, SynonymGroup } from "../domain/lexicon.js";
import type {
  RetrievalAuthenticator,
  RetrievalPrincipal,
  SpaceDirectoryLike,
} from "./retrieval.routes.js";

export interface LexiconAuthorizerLike {
  require(input: {
    principal: RetrievalPrincipal;
    action: "read" | "write";
    resourceType: "space";
    resourceId: number;
    namespaceId: number;
  }): Promise<void>;
}

export interface LexiconRouteDeps {
  service: LexiconService;
  importer: LexiconImportService;
  readFile?: (fileName: string, body: Buffer) => Promise<string>;
  authenticator: RetrievalAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: LexiconAuthorizerLike;
  gate?: NamespacePluginGate;
}

const invalid = (message = "invalid_request"): AppError =>
  new AppError("invalid_argument", 400, message);

function limitOf(raw: unknown): number {
  const value = Number(raw ?? 20);
  if (!Number.isInteger(value)) return 20;
  return Math.min(Math.max(value, 1), 100);
}

function offsetOf(raw: unknown): number {
  const value = Number(raw ?? 0);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function entryResponse(
  entry: SynonymGroup,
  namespacePublicId: string,
): LexiconEntryResponse {
  return {
    id: entry.publicId,
    word: entry.word,
    description: entry.description,
    children: entry.children.map((child) => ({ id: child.publicId, word: child.word })),
    namespace_id: namespacePublicId,
    created_at: entry.createdAt.toISOString(),
    updated_at: entry.updatedAt.toISOString(),
  };
}

function paramOf(request: FastifyRequest, name: string): string {
  const value = (request.params as Record<string, string | undefined>)[name];
  if (value === undefined || value === "") {
    throw invalid();
  }
  return value;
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

function namespacePublicIdOf(value: Record<string, unknown>): string | undefined {
  return stringField(value.namespace_id);
}

interface MultipartImport {
  file: { name: string; body: Buffer };
  fields: Record<string, string>;
}

function isFileTooLarge(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const record = error as { code?: unknown; statusCode?: unknown };
  return record.code === "FST_REQ_FILE_TOO_LARGE" || record.statusCode === 413;
}

async function readMultipartImport(request: FastifyRequest): Promise<MultipartImport> {
  const fields: Record<string, string> = {};
  let file: { name: string; body: Buffer } | undefined;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (file !== undefined) {
        throw invalid("multiple_files");
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of part.file) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          size += buffer.length;
          if (size > LEXICON_IMPORT_MAX_FILE_BYTES) {
            throw new AppError("invalid_argument", 400, "lexicon_import_file_too_large");
          }
          chunks.push(buffer);
        }
      } catch (error) {
        if (
          error instanceof AppError ||
          isFileTooLarge(error)
        ) {
          throw error instanceof AppError
            ? error
            : new AppError("invalid_argument", 400, "lexicon_import_file_too_large");
        }
        throw error;
      }
      if (part.file.truncated) {
        throw new AppError("invalid_argument", 400, "lexicon_import_file_too_large");
      }
      file = { name: part.filename, body: Buffer.concat(chunks) };
    } else {
      fields[part.fieldname] = String(part.value);
    }
  }
  if (file === undefined) {
    throw invalid("file_required");
  }
  return { file, fields };
}

export function registerLexiconRoutes(app: AppServer, deps: LexiconRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const resolveNamespace = async (
    orgId: number,
    publicId: string | undefined,
  ): Promise<{ id: number; publicId: string }> => {
    if (publicId === undefined) {
      throw invalid("namespace_id_required");
    }
    const [id] = await deps.spaces.resolve(orgId, [publicId]);
    if (id === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    return { id, publicId };
  };

  const authorize = async (
    principal: RetrievalPrincipal,
    action: "read" | "write",
    namespaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal,
      action,
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
  };

  // Lexicon writes need the `retrieval.lexicon` capability; GET stays available.
  const gate = deps.gate ?? allowAllPluginGate;
  const requireLexiconEnabled = (namespaceId: number): Promise<void> =>
    gate.requireEnabled(namespaceId, "retrieval.lexicon");

  const register = (path: string, kind: LexiconKind): void => {
    app.get(`${path}`, { preHandler: authenticate }, async (request) => {
      const principal = principalOf(request);
      const query = request.query as Record<string, unknown>;
      const namespace = await resolveNamespace(
        principal.orgId,
        namespacePublicIdOf(query),
      );
      await authorize(principal, "read", namespace.id);
      const word = typeof query.word === "string" ? query.word : undefined;
      const limit = limitOf(query.limit);
      const offset = offsetOf(query.offset);
      const [items, total] = await Promise.all([
        deps.service.list({
          orgId: principal.orgId,
          namespaceId: namespace.id,
          kind,
          word: word ?? "",
          limit,
          offset,
        }),
        deps.service.count(principal.orgId, namespace.id, kind, word),
      ]);
      const response: LexiconListResponse = {
        items: items.map((item) => entryResponse(item, namespace.publicId)),
        total,
      };
      return response;
    });

    app.post(`${path}`, { preHandler: authenticate }, async (request) => {
      const parsed = lexiconCreateSchema.safeParse(request.body);
      if (!parsed.success) {
        throw invalid();
      }
      const principal = principalOf(request);
      const namespace = await resolveNamespace(
        principal.orgId,
        namespacePublicIdOf(objectOf(request.body)),
      );
      await authorize(principal, "write", namespace.id);
      await requireLexiconEnabled(namespace.id);
      const entry = await deps.service.create({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        kind,
        createdBy: principal.userId,
        word: parsed.data.word,
        childWords: parsed.data.child_words,
        description: parsed.data.description,
      });
      return entryResponse(entry, namespace.publicId);
    });

    app.get(`${path}/:id`, { preHandler: authenticate }, async (request) => {
      const principal = principalOf(request);
      const namespace = await resolveNamespace(
        principal.orgId,
        namespacePublicIdOf(objectOf(request.query)),
      );
      await authorize(principal, "read", namespace.id);
      return entryResponse(
        await deps.service.get(
          principal.orgId,
          namespace.id,
          kind,
          paramOf(request, "id"),
        ),
        namespace.publicId,
      );
    });

    app.patch(`${path}/:id`, { preHandler: authenticate }, async (request) => {
      const parsed = lexiconUpdateSchema.safeParse(request.body);
      if (!parsed.success) {
        throw invalid();
      }
      const principal = principalOf(request);
      const namespace = await resolveNamespace(
        principal.orgId,
        namespacePublicIdOf({
          ...objectOf(request.query),
          ...objectOf(request.body),
        }),
      );
      await authorize(principal, "write", namespace.id);
      await requireLexiconEnabled(namespace.id);
      return entryResponse(
        await deps.service.update({
          orgId: principal.orgId,
          namespaceId: namespace.id,
          kind,
          publicId: paramOf(request, "id"),
          word: parsed.data.word,
          childWords: parsed.data.child_words,
          description: parsed.data.description,
        }),
        namespace.publicId,
      );
    });

    app.delete(`${path}/:id`, { preHandler: authenticate }, async (request, reply) => {
      const principal = principalOf(request);
      const namespace = await resolveNamespace(
        principal.orgId,
        namespacePublicIdOf({
          ...objectOf(request.query),
          ...objectOf(request.body),
        }),
      );
      await authorize(principal, "write", namespace.id);
      await requireLexiconEnabled(namespace.id);
      await deps.service.remove(
        principal.orgId,
        namespace.id,
        kind,
        paramOf(request, "id"),
      );
      return reply.code(204).send();
    });
  };

  app.post("/v3/lexicon/synonyms/import/preview", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    if (request.isMultipart()) {
      const { file, fields } = await readMultipartImport(request);
      const namespace = await resolveNamespace(
        principal.orgId,
        stringField(fields.namespace_id),
      );
      await authorize(principal, "write", namespace.id);
      await requireLexiconEnabled(namespace.id);
      if (deps.readFile === undefined) {
        throw new AppError("internal_error", 500, "lexicon_import_reader_unavailable");
      }
      const text = await deps.readFile(file.name, file.body);
      return deps.importer.preview({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        text,
      });
    }
    const parsed = lexiconImportPreviewSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const namespace = await resolveNamespace(
      principal.orgId,
      parsed.data.namespace_id,
    );
    await authorize(principal, "write", namespace.id);
    await requireLexiconEnabled(namespace.id);
    return deps.importer.preview({
      orgId: principal.orgId,
      namespaceId: namespace.id,
      text: parsed.data.text,
    });
  });

  app.post("/v3/lexicon/synonyms/bulk", { preHandler: authenticate }, async (request) => {
    const parsed = lexiconBulkCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const namespace = await resolveNamespace(
      principal.orgId,
      parsed.data.namespace_id,
    );
    await authorize(principal, "write", namespace.id);
    await requireLexiconEnabled(namespace.id);
    const created = await deps.service.bulkCreate({
      orgId: principal.orgId,
      namespaceId: namespace.id,
      kind: "synonym",
      createdBy: principal.userId,
      items: parsed.data.items.map((item) => ({
        word: item.word,
        ...(item.child_words === undefined ? {} : { childWords: item.child_words }),
      })),
    });
    const response: LexiconBulkCreateResponse = { created };
    return response;
  });

  register("/v3/lexicon/synonyms", "synonym");
  register("/v3/lexicon/terms", "major");
}
