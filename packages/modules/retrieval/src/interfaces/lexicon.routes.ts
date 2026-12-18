import "@fastify/multipart";
import {
  lexiconBulkCreateSchema,
  lexiconCreateSchema,
  lexiconImportPreviewSchema,
  lexiconTermBulkCreateSchema,
  lexiconTermImportPreviewSchema,
  lexiconUpdateSchema,
  type LexiconBulkCreateResponse,
  type LexiconEntryResponse,
  type LexiconListResponse,
} from "@corekg/contracts";
import {
  AppError,
  allowAllPluginGate,
  readImportMultipart,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { LexiconImportService } from "../application/lexicon-import-service.js";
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
  readFile: (fileName: string, body: Buffer) => Promise<string>;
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

  type ImportBulkItem = {
    word: string;
    childWords?: string[];
    description?: string;
  };

  const registerImportPreview = <T>(
    path: string,
    parseBody: (body: unknown) => { namespace_id: string; text: string } | undefined,
    preview: (input: {
      orgId: number;
      namespaceId: number;
      text: string;
    }) => Promise<T>,
  ): void => {
    app.post(path, { preHandler: authenticate }, async (request) => {
      const principal = principalOf(request);
      if (request.isMultipart()) {
        const { file, fields } = await readImportMultipart(request, {
          errorPrefix: "lexicon_import",
        });
        const namespace = await resolveNamespace(
          principal.orgId,
          stringField(fields.namespace_id),
        );
        await authorize(principal, "write", namespace.id);
        await requireLexiconEnabled(namespace.id);
        const text = await deps.readFile(file.name, file.body);
        return preview({
          orgId: principal.orgId,
          namespaceId: namespace.id,
          text,
        });
      }
      const parsed = parseBody(request.body);
      if (parsed === undefined) {
        throw invalid();
      }
      const namespace = await resolveNamespace(
        principal.orgId,
        parsed.namespace_id,
      );
      await authorize(principal, "write", namespace.id);
      await requireLexiconEnabled(namespace.id);
      return preview({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        text: parsed.text,
      });
    });
  };

  const registerImportBulk = (
    path: string,
    kind: LexiconKind,
    parseBody: (
      body: unknown,
    ) => { namespace_id: string; items: ImportBulkItem[] } | undefined,
  ): void => {
    app.post(path, { preHandler: authenticate }, async (request) => {
      const parsed = parseBody(request.body);
      if (parsed === undefined) {
        throw invalid();
      }
      const principal = principalOf(request);
      const namespace = await resolveNamespace(
        principal.orgId,
        parsed.namespace_id,
      );
      await authorize(principal, "write", namespace.id);
      await requireLexiconEnabled(namespace.id);
      const created = await deps.service.bulkCreate({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        kind,
        createdBy: principal.userId,
        items: parsed.items,
      });
      const response: LexiconBulkCreateResponse = { created };
      return response;
    });
  };

  registerImportPreview(
    "/v3/lexicon/synonyms/import/preview",
    (body) => {
      const parsed = lexiconImportPreviewSchema.safeParse(body);
      return parsed.success ? parsed.data : undefined;
    },
    (input) => deps.importer.preview(input),
  );

  registerImportBulk("/v3/lexicon/synonyms/bulk", "synonym", (body) => {
    const parsed = lexiconBulkCreateSchema.safeParse(body);
    if (!parsed.success) {
      return undefined;
    }
    return {
      namespace_id: parsed.data.namespace_id,
      items: parsed.data.items.map((item) => ({
        word: item.word,
        ...(item.child_words === undefined ? {} : { childWords: item.child_words }),
      })),
    };
  });

  registerImportPreview(
    "/v3/lexicon/terms/import/preview",
    (body) => {
      const parsed = lexiconTermImportPreviewSchema.safeParse(body);
      return parsed.success ? parsed.data : undefined;
    },
    (input) => deps.importer.previewTerms(input),
  );

  registerImportBulk("/v3/lexicon/terms/bulk", "major", (body) => {
    const parsed = lexiconTermBulkCreateSchema.safeParse(body);
    if (!parsed.success) {
      return undefined;
    }
    return {
      namespace_id: parsed.data.namespace_id,
      items: parsed.data.items.map((item) => ({
        word: item.word,
        description: item.description,
      })),
    };
  });

  register("/v3/lexicon/synonyms", "synonym");
  register("/v3/lexicon/terms", "major");
}
