import { basename } from "node:path";
import type { AclAction, ResourceType } from "@corekg/shared";
import { AppError, type AppServer } from "@corekg/framework";
import "@fastify/multipart";
import type { FastifyRequest } from "fastify";
import type { DocumentService } from "../application/document-service.js";
import type { TagService } from "../application/tag-service.js";
import { documentDto, nodeDto, versionDto } from "./dto.js";

export interface DocumentPrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
  sysRole?: string | undefined;
}

export interface DocumentAuthenticator {
  authenticate(request: FastifyRequest): Promise<void>;
  principalOf(request: FastifyRequest): DocumentPrincipal;
}

/** Structural copy of tenancy's `SpaceDirectory`; the backend injects it. */
export interface SpaceDirectoryLike {
  resolve(orgId: number, publicIds: string[]): Promise<number[]>;
  publicIds(orgId: number, ids: number[]): Promise<Map<number, string>>;
}

/** Structural copy of the permission module's authorizer. */
export interface AuthorizerLike {
  require(input: {
    principal: DocumentPrincipal;
    action: AclAction;
    resourceType: ResourceType;
    resourceId: number;
    namespaceId?: number;
  }): Promise<void>;
}

export interface DocumentRouteDeps {
  service: DocumentService;
  authenticator: DocumentAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  /** Attaches tags to tree rows when the tag module is wired. */
  tags?: Pick<TagService, "tagsOfDocuments">;
}

const MAX_LIMIT = 100;
const MAX_PREVIEW_SECONDS = 3600;

export function registerDocumentRoutes(app: AppServer, deps: DocumentRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const authorize = async (
    request: FastifyRequest,
    action: AclAction,
    resourceType: ResourceType,
    resourceId: number,
    namespaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType,
      resourceId,
      namespaceId,
    });
  };

  const resolveNamespace = async (
    orgId: number,
    publicId: string | undefined,
  ): Promise<number> => {
    if (publicId === undefined || publicId === "") {
      throw invalid("namespace_id_required");
    }
    const [namespaceId] = await deps.spaces.resolve(orgId, [publicId]);
    return namespaceId as number;
  };

  const namespacePublicId = async (orgId: number, namespaceId: number): Promise<string> => {
    const ids = await deps.spaces.publicIds(orgId, [namespaceId]);
    const publicId = ids.get(namespaceId);
    if (publicId === undefined) {
      throw notFound();
    }
    return publicId;
  };

  const namespaceField = (value: Record<string, unknown>): string | undefined =>
    stringField(value.namespace_id);

  app.post("/v3/documents", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { file, fields } = await readMultipart(request);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(fields));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    const parentId = await deps.service.resolveParentId(
      principal.orgId,
      namespaceId,
      fields.parent_id,
    );
    const title = fields.title?.trim() || basename(file.name);
    const result = await deps.service.create({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      parentId,
      title,
      fileName: file.name,
      mimeType: file.mimeType,
      body: file.body,
    });
    return {
      document: documentDto(result.document, await namespacePublicId(principal.orgId, namespaceId)),
      version: versionDto(result.version),
      parse_status: result.version.parseStatus,
      ...(result.taskId === undefined ? {} : { task_id: result.taskId }),
    };
  });

  app.get("/v3/documents", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(query));
    await authorize(request, "read", "space", namespaceId, namespaceId);
    const parentId = await deps.service.resolveParentId(
      principal.orgId,
      namespaceId,
      stringField(query.parent_id),
    );
    const limit = limitOf(query.limit);
    const cursor = integerField(query.cursor);
    const items = await deps.service.list(namespaceId, {
      parentId,
      ...(stringField(query.q) === undefined ? {} : { q: stringField(query.q) as string }),
      ...(cursor === undefined ? {} : { cursor }),
      limit,
    });
    const publicNamespaceId = await namespacePublicId(principal.orgId, namespaceId);
    return {
      items: items.map((document) => documentDto(document, publicNamespaceId)),
      next_cursor: items.length === limit ? String(items[items.length - 1]!.id) : null,
    };
  });

  app.get("/v3/documents/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "read", "document", document.id, document.namespaceId);
    const versions = await deps.service.versions(
      principal.orgId,
      document.namespaceId,
      document.publicId,
    );
    return {
      document: documentDto(document, await namespacePublicId(principal.orgId, document.namespaceId)),
      versions: versions.map(versionDto),
    };
  });

  app.get("/v3/documents/:id/versions", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "read", "document", document.id, document.namespaceId);
    const versions = await deps.service.versions(
      principal.orgId,
      document.namespaceId,
      document.publicId,
    );
    return { items: versions.map(versionDto) };
  });

  app.post("/v3/documents/:id/versions", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "write", "document", document.id, document.namespaceId);
    const { file } = await readMultipart(request);
    const result = await deps.service.addVersion(principal.orgId, document.namespaceId, id, {
      actorId: principal.userId,
      fileName: file.name,
      mimeType: file.mimeType,
      body: file.body,
    });
    return {
      document: documentDto(result.document, await namespacePublicId(principal.orgId, document.namespaceId)),
      version: versionDto(result.version),
      parse_status: result.version.parseStatus,
      ...(result.taskId === undefined ? {} : { task_id: result.taskId }),
    };
  });

  app.post(
    "/v3/documents/:id/versions/:versionId/current",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { id, versionId } = request.params as { id: string; versionId: string };
      const document = await deps.service.getByPublicId(principal.orgId, id);
      await authorize(request, "write", "document", document.id, document.namespaceId);
      const versionNo = Number(versionId);
      if (!Number.isInteger(versionNo) || versionNo <= 0) {
        throw invalid("invalid_version");
      }
      const result = await deps.service.switchCurrent(
        principal.orgId,
        document.namespaceId,
        principal.userId,
        id,
        versionNo,
      );
      return {
        document: documentDto(
          result.document,
          await namespacePublicId(principal.orgId, document.namespaceId),
        ),
        previous_version_id: result.previousVersionId,
      };
    },
  );

  app.get(
    "/v3/documents/:id/versions/:versionId/preview-url",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { id, versionId } = request.params as { id: string; versionId: string };
      const document = await deps.service.getByPublicId(principal.orgId, id);
      await authorize(request, "read", "document", document.id, document.namespaceId);
      const versionNo = Number(versionId);
      if (!Number.isInteger(versionNo) || versionNo <= 0) {
        throw invalid("invalid_version");
      }
      const expires = Math.min(
        Math.max(integerField(objectOf(request.query).expires) ?? 300, 30),
        MAX_PREVIEW_SECONDS,
      );
      return {
        url: await deps.service.previewUrl(principal.orgId, id, versionNo, expires),
        expires_in: expires,
      };
    },
  );

  app.get(
    "/v3/documents/:id/versions/:versionId/content",
    { preHandler: authenticate },
    async (request, reply) => {
      const principal = principalOf(request);
      const { id, versionId } = request.params as { id: string; versionId: string };
      const document = await deps.service.getByPublicId(principal.orgId, id);
      await authorize(request, "read", "document", document.id, document.namespaceId);
      const versionNo = Number(versionId);
      if (!Number.isInteger(versionNo) || versionNo <= 0) {
        throw invalid("invalid_version");
      }
      const content = await deps.service.versionContent(principal.orgId, id, versionNo);
      return reply
        .type(content.mimeType)
        .header("cache-control", "private, max-age=300")
        .header("content-disposition", contentDisposition(content.filename))
        .send(content.body);
    },
  );

  app.get(
    "/v3/documents/:id/versions/:versionId/blocks/:blockId/asset",
    { preHandler: authenticate },
    async (request, reply) => {
      const principal = principalOf(request);
      const { id, versionId, blockId } = request.params as {
        id: string;
        versionId: string;
        blockId: string;
      };
      const document = await deps.service.getByPublicId(principal.orgId, id);
      await authorize(request, "read", "document", document.id, document.namespaceId);
      const versionNo = Number(versionId);
      if (!Number.isInteger(versionNo) || versionNo <= 0) {
        throw invalid("invalid_version");
      }
      const asset = await deps.service.versionBlockAsset({
        orgId: principal.orgId,
        publicId: id,
        versionNo,
        blockId,
      });
      return reply
        .type(asset.mimeType)
        .header("cache-control", "private, max-age=300")
        .send(asset.body);
    },
  );

  app.delete("/v3/documents/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "delete", "document", document.id, document.namespaceId);
    await deps.service.softDelete(principal.orgId, document.namespaceId, principal.userId, id);
    return reply.status(204).send();
  });

  app.post("/v3/documents/:id/purge", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    if (principal.sysRole !== "sys_admin") {
      throw new AppError("permission_denied", 403, "sys_admin_required");
    }
    const { id } = request.params as { id: string };
    const document = await deps.service.getAnyStatusByPublicId(principal.orgId, id);
    await authorize(request, "delete", "document", document.id, document.namespaceId);
    const body = objectOf(request.body);
    await deps.service.purge({
      orgId: principal.orgId,
      namespaceId: document.namespaceId,
      actorId: principal.userId,
      publicId: id,
      ...(stringField(body.reason) === undefined ? {} : { reason: stringField(body.reason) as string }),
      ...(body.force === true ? { force: true } : {}),
    });
    return reply.status(204).send();
  });

  app.get("/v3/documents/tree", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(query));
    await authorize(request, "read", "space", namespaceId, namespaceId);
    const nodes = await deps.service.tree(
      principal.orgId,
      namespaceId,
      stringField(query.parent_id),
    );
    const documentIds = nodes
      .map((node) => node.documentId)
      .filter((id): id is number => id !== null);
    const tags =
      deps.tags === undefined
        ? undefined
        : await deps.tags.tagsOfDocuments(principal.orgId, documentIds);
    return {
      items: nodes.map((node) =>
        nodeDto(
          node,
          {
            parentPublicId: node.parentPublicId,
            documentPublicId: node.documentPublicId,
          },
          tags === undefined
            ? undefined
            : (tags.get(node.documentId ?? -1) ?? []).map((tag) => ({
                id: tag.publicId,
                name: tag.name,
              })),
        ),
      ),
    };
  });

  app.post("/v3/nodes", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const namespaceId = await resolveNamespace(principal.orgId, namespaceField(body));
    await authorize(request, "write", "space", namespaceId, namespaceId);
    const node = await deps.service.createNode({
      orgId: principal.orgId,
      namespaceId,
      actorId: principal.userId,
      ...(stringField(body.parent_id) === undefined
        ? {}
        : { parentPublicId: stringField(body.parent_id) as string }),
      name: requiredString(body, "name"),
      isDir: body.is_dir === true,
      ...(integerField(body.sort) === undefined ? {} : { sort: integerField(body.sort) as number }),
    });
    return nodeDto(node, { parentPublicId: null, documentPublicId: null });
  });

  app.get("/v3/nodes/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const node = await deps.service.nodeByPublicId(principal.orgId, id);
    await authorize(request, "read", "document", node.id, node.namespaceId);
    return nodeDto(node, {
      parentPublicId: await deps.service.parentPublicIdOf(node),
      documentPublicId:
        node.documentId === null
          ? null
          : await deps.service.documentPublicIdOf(node.documentId),
    });
  });

  app.patch("/v3/nodes/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const node = await deps.service.nodeByPublicId(principal.orgId, id);
    await authorize(request, "write", "document", node.id, node.namespaceId);
    const body = objectOf(request.body);
    let updated = node;
    const name = stringField(body.name);
    if (name !== undefined) {
      updated = await deps.service.renameNode({
        orgId: principal.orgId,
        namespaceId: node.namespaceId,
        actorId: principal.userId,
        publicId: id,
        name,
      });
    }
    if (Object.hasOwn(body, "parent_id")) {
      updated = await deps.service.moveNode({
        orgId: principal.orgId,
        namespaceId: node.namespaceId,
        actorId: principal.userId,
        publicId: id,
        parentPublicId: stringField(body.parent_id) ?? null,
      });
    }
    return nodeDto(updated, {
      parentPublicId: await deps.service.parentPublicIdOf(updated),
      documentPublicId:
        updated.documentId === null
          ? null
          : await deps.service.documentPublicIdOf(updated.documentId),
    });
  });

  app.delete("/v3/nodes/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const node = await deps.service.nodeByPublicId(principal.orgId, id);
    await authorize(request, "delete", "document", node.id, node.namespaceId);
    await deps.service.deleteNode({
      orgId: principal.orgId,
      namespaceId: node.namespaceId,
      actorId: principal.userId,
      publicId: id,
    });
    return reply.status(204).send();
  });
}

interface MultipartFile {
  name: string;
  mimeType: string;
  body: Buffer;
}

export async function readMultipart(
  request: FastifyRequest,
): Promise<{ file: MultipartFile; fields: Record<string, string> }> {
  const fields: Record<string, string> = {};
  let file: MultipartFile | undefined;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (file !== undefined) {
        throw invalid("multiple_files");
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
    throw invalid("file_required");
  }
  return { file, fields };
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError => new AppError("document_not_found", 404, "document_not_found");

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function contentDisposition(name: string): string {
  const cleaned = (name || "document").replace(/[\r\n"\\]/g, "_").slice(0, 200);
  const ascii = Array.from(cleaned, (char) =>
    char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) <= 0x7e ? char : "_",
  ).join("");
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function integerField(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function requiredString(body: Record<string, unknown>, key: string): string {
  const value = stringField(body[key]);
  if (value === undefined) {
    throw invalid(`${key}_required`);
  }
  return value;
}

function limitOf(value: unknown): number {
  const limit = integerField(value) ?? 20;
  return Math.min(Math.max(limit, 1), MAX_LIMIT);
}
