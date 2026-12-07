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
    spaceId: number;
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
    spaceId: number,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType,
      resourceId,
      spaceId,
    });
  };

  const resolveSpace = async (orgId: number, publicId: string | undefined): Promise<number> => {
    if (publicId === undefined || publicId === "") {
      throw invalid("space_id_required");
    }
    const [spaceId] = await deps.spaces.resolve(orgId, [publicId]);
    return spaceId as number;
  };

  const spacePublicId = async (orgId: number, spaceId: number): Promise<string> => {
    const ids = await deps.spaces.publicIds(orgId, [spaceId]);
    const publicId = ids.get(spaceId);
    if (publicId === undefined) {
      throw notFound();
    }
    return publicId;
  };

  app.post("/v3/documents", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { file, fields } = await readMultipart(request);
    const spaceId = await resolveSpace(principal.orgId, fields.space_id);
    await authorize(request, "write", "space", spaceId, spaceId);
    const parentId = await deps.service.resolveParentId(
      principal.orgId,
      spaceId,
      fields.parent_id,
    );
    const title = fields.title?.trim() || basename(file.name);
    const result = await deps.service.create({
      orgId: principal.orgId,
      spaceId,
      actorId: principal.userId,
      parentId,
      title,
      fileName: file.name,
      mimeType: file.mimeType,
      body: file.body,
    });
    return {
      document: documentDto(result.document, await spacePublicId(principal.orgId, spaceId)),
      version: versionDto(result.version),
      parse_status: result.version.parseStatus,
    };
  });

  app.get("/v3/documents", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const spaceId = await resolveSpace(principal.orgId, stringField(query.space_id));
    await authorize(request, "read", "space", spaceId, spaceId);
    const parentId = await deps.service.resolveParentId(
      principal.orgId,
      spaceId,
      stringField(query.parent_id),
    );
    const limit = limitOf(query.limit);
    const cursor = integerField(query.cursor);
    const items = await deps.service.list(spaceId, {
      parentId,
      ...(stringField(query.q) === undefined ? {} : { q: stringField(query.q) as string }),
      ...(cursor === undefined ? {} : { cursor }),
      limit,
    });
    const publicSpaceId = await spacePublicId(principal.orgId, spaceId);
    return {
      items: items.map((document) => documentDto(document, publicSpaceId)),
      next_cursor: items.length === limit ? String(items[items.length - 1]!.id) : null,
    };
  });

  app.get("/v3/documents/:id", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "read", "document", document.id, document.spaceId);
    const versions = await deps.service.versions(
      principal.orgId,
      document.spaceId,
      document.publicId,
    );
    return {
      document: documentDto(document, await spacePublicId(principal.orgId, document.spaceId)),
      versions: versions.map(versionDto),
    };
  });

  app.get("/v3/documents/:id/versions", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "read", "document", document.id, document.spaceId);
    const versions = await deps.service.versions(
      principal.orgId,
      document.spaceId,
      document.publicId,
    );
    return { items: versions.map(versionDto) };
  });

  app.post("/v3/documents/:id/versions", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "write", "document", document.id, document.spaceId);
    const { file } = await readMultipart(request);
    const result = await deps.service.addVersion(principal.orgId, document.spaceId, id, {
      actorId: principal.userId,
      fileName: file.name,
      mimeType: file.mimeType,
      body: file.body,
    });
    return {
      document: documentDto(result.document, await spacePublicId(principal.orgId, document.spaceId)),
      version: versionDto(result.version),
      parse_status: result.version.parseStatus,
    };
  });

  app.post(
    "/v3/documents/:id/versions/:versionId/current",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { id, versionId } = request.params as { id: string; versionId: string };
      const document = await deps.service.getByPublicId(principal.orgId, id);
      await authorize(request, "write", "document", document.id, document.spaceId);
      const versionNo = Number(versionId);
      if (!Number.isInteger(versionNo) || versionNo <= 0) {
        throw invalid("invalid_version");
      }
      const result = await deps.service.switchCurrent(
        principal.orgId,
        document.spaceId,
        principal.userId,
        id,
        versionNo,
      );
      return {
        document: documentDto(
          result.document,
          await spacePublicId(principal.orgId, document.spaceId),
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
      await authorize(request, "read", "document", document.id, document.spaceId);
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

  app.delete("/v3/documents/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const { id } = request.params as { id: string };
    const document = await deps.service.getByPublicId(principal.orgId, id);
    await authorize(request, "delete", "document", document.id, document.spaceId);
    await deps.service.softDelete(principal.orgId, document.spaceId, principal.userId, id);
    return reply.status(204).send();
  });

  app.post("/v3/documents/:id/purge", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    if (principal.sysRole !== "sys_admin") {
      throw new AppError("permission_denied", 403, "sys_admin_required");
    }
    const { id } = request.params as { id: string };
    const document = await deps.service.getAnyStatusByPublicId(principal.orgId, id);
    await authorize(request, "delete", "document", document.id, document.spaceId);
    const body = objectOf(request.body);
    await deps.service.purge({
      orgId: principal.orgId,
      spaceId: document.spaceId,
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
    const spaceId = await resolveSpace(principal.orgId, stringField(query.space_id));
    await authorize(request, "read", "space", spaceId, spaceId);
    const nodes = await deps.service.tree(
      principal.orgId,
      spaceId,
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
    const spaceId = await resolveSpace(principal.orgId, stringField(body.space_id));
    await authorize(request, "write", "space", spaceId, spaceId);
    const node = await deps.service.createNode({
      orgId: principal.orgId,
      spaceId,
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
    await authorize(request, "read", "document", node.id, node.spaceId);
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
    await authorize(request, "write", "document", node.id, node.spaceId);
    const body = objectOf(request.body);
    let updated = node;
    const name = stringField(body.name);
    if (name !== undefined) {
      updated = await deps.service.renameNode({
        orgId: principal.orgId,
        spaceId: node.spaceId,
        actorId: principal.userId,
        publicId: id,
        name,
      });
    }
    if (Object.hasOwn(body, "parent_id")) {
      updated = await deps.service.moveNode({
        orgId: principal.orgId,
        spaceId: node.spaceId,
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
    await authorize(request, "delete", "document", node.id, node.spaceId);
    await deps.service.deleteNode({
      orgId: principal.orgId,
      spaceId: node.spaceId,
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
