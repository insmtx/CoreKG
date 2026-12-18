import {
  documentTagsSchema,
  tagBulkCreateSchema,
  tagCreateSchema,
  tagGroupCreateSchema,
  tagGroupUpdateSchema,
  tagImportPreviewSchema,
  tagUpdateSchema,
  type DocumentTagsResponse,
  type TagBulkCreateResponse,
  type TagGroupListResponse,
  type TagGroupResponse,
  type TagListResponse,
  type TagResponse,
  type TagTreeResponse,
} from "@corekg/contracts";
import {
  AppError,
  allowAllPluginGate,
  readImportMultipart,
  readImportText,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { DocumentService } from "../application/document-service.js";
import type { TagImportService } from "../application/tag-import-service.js";
import type { TagService } from "../application/tag-service.js";
import type { TagGroup, TagWithGroup } from "../domain/tag.js";
import type {
  AuthorizerLike,
  DocumentAuthenticator,
  SpaceDirectoryLike,
} from "./document.routes.js";

export interface TagRouteDeps {
  service: TagService;
  documents: DocumentService;
  importer?: TagImportService;
  readFile?: (fileName: string, body: Buffer) => Promise<string>;
  authenticator: DocumentAuthenticator;
  authorizer: AuthorizerLike;
  spaces: SpaceDirectoryLike;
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

const groupDto = (group: TagGroup, namespacePublicId: string): TagGroupResponse => ({
  id: group.publicId,
  name: group.name,
  namespace_id: namespacePublicId,
  created_at: group.createdAt.toISOString(),
});

const tagDto = (tag: TagWithGroup, namespacePublicId: string): TagResponse => ({
  id: tag.publicId,
  name: tag.name,
  group_id: tag.groupPublicId,
  group_name: tag.groupName,
  namespace_id: namespacePublicId,
  created_at: tag.createdAt.toISOString(),
});

export function registerTagRoutes(app: AppServer, deps: TagRouteDeps): void {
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
    const publicIds = await deps.spaces.publicIds(orgId, [id]);
    return { id, publicId: publicIds.get(id) ?? publicId };
  };

  const authorize = async (
    request: FastifyRequest,
    action: "read" | "write",
    namespace: { id: number; publicId: string },
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType: "space",
      resourceId: namespace.id,
      namespaceId: namespace.id,
    });
  };

  // Tag writes need the `document.tags` capability; reads stay available.
  const gate = deps.gate ?? allowAllPluginGate;
  const requireTagsEnabled = (namespaceId: number): Promise<void> =>
    gate.requireEnabled(namespaceId, "document.tags");

  if (deps.importer !== undefined) {
    const importer = deps.importer;
    const readFile =
      deps.readFile ??
      ((fileName: string, body: Buffer) =>
        readImportText(fileName, body, { errorPrefix: "tag_import" }));

    app.post("/v3/tags/import/preview", { preHandler: authenticate }, async (request) => {
      const principal = principalOf(request);
      if (request.isMultipart()) {
        const { file, fields } = await readImportMultipart(request, {
          errorPrefix: "tag_import",
        });
        const namespace = await resolveNamespace(
          principal.orgId,
          stringField(fields.namespace_id),
        );
        await authorize(request, "write", namespace);
        await requireTagsEnabled(namespace.id);
        const text = await readFile(file.name, file.body);
        return importer.preview({
          orgId: principal.orgId,
          namespaceId: namespace.id,
          text,
        });
      }
      const parsed = tagImportPreviewSchema.safeParse(request.body);
      if (!parsed.success) {
        throw invalid();
      }
      const namespace = await resolveNamespace(
        principal.orgId,
        parsed.data.namespace_id,
      );
      await authorize(request, "write", namespace);
      await requireTagsEnabled(namespace.id);
      return importer.preview({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        text: parsed.data.text,
      });
    });
  }

  app.post("/v3/tags/bulk", { preHandler: authenticate }, async (request) => {
    const parsed = tagBulkCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const namespace = await resolveNamespace(
      principal.orgId,
      parsed.data.namespace_id,
    );
    await authorize(request, "write", namespace);
    await requireTagsEnabled(namespace.id);
    const created = await deps.service.bulkCreate({
      orgId: principal.orgId,
      namespaceId: namespace.id,
      createdBy: principal.userId,
      items: parsed.data.items,
    });
    const response: TagBulkCreateResponse = { created };
    return response;
  });

  app.get("/v3/tag-groups", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespace = await resolveNamespace(
      principal.orgId,
      namespacePublicIdOf(query),
    );
    await authorize(request, "read", namespace);
    const name = stringField(query.name);
    const limit = limitOf(query.limit);
    const offset = offsetOf(query.offset);
    const [items, total] = await Promise.all([
      deps.service.listGroups({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        ...(name === undefined ? {} : { name }),
        limit,
        offset,
      }),
      deps.service.countGroups(principal.orgId, namespace.id, name),
    ]);
    const response: TagGroupListResponse = {
      items: items.map((item) => groupDto(item, namespace.publicId)),
      total,
    };
    return response;
  });

  app.post("/v3/tag-groups", { preHandler: authenticate }, async (request) => {
    const parsed = tagGroupCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const namespace = await resolveNamespace(
      principal.orgId,
      namespacePublicIdOf(objectOf(request.body)),
    );
    await authorize(request, "write", namespace);
    await requireTagsEnabled(namespace.id);
    return groupDto(
      await deps.service.createGroup(
        principal.orgId,
        namespace.id,
        principal.userId,
        parsed.data.name,
      ),
      namespace.publicId,
    );
  });

  app.patch("/v3/tag-groups/:id", { preHandler: authenticate }, async (request) => {
    const merged = { ...objectOf(request.query), ...objectOf(request.body) };
    const parsed = tagGroupUpdateSchema.safeParse(merged);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const namespace = await resolveNamespace(principal.orgId, parsed.data.namespace_id);
    await authorize(request, "write", namespace);
    await requireTagsEnabled(namespace.id);
    return groupDto(
      await deps.service.renameGroup(
        principal.orgId,
        namespace.id,
        paramOf(request, "id"),
        parsed.data.name,
      ),
      namespace.publicId,
    );
  });

  app.delete("/v3/tag-groups/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const namespace = await resolveNamespace(
      principal.orgId,
      namespacePublicIdOf({
        ...objectOf(request.query),
        ...objectOf(request.body),
      }),
    );
    await authorize(request, "write", namespace);
    await requireTagsEnabled(namespace.id);
    await deps.service.deleteGroup(
      principal.orgId,
      namespace.id,
      paramOf(request, "id"),
    );
    return reply.code(204).send();
  });

  app.get("/v3/tags/tree", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespace = await resolveNamespace(
      principal.orgId,
      namespacePublicIdOf(query),
    );
    await authorize(request, "read", namespace);
    const nodes = await deps.service.tree(principal.orgId, namespace.id);
    const response: TagTreeResponse = {
      groups: nodes.map((node) => ({
        id: node.group.publicId,
        name: node.group.name,
        tags: node.tags.map((tag) => ({ id: tag.publicId, name: tag.name })),
      })),
    };
    return response;
  });

  app.get("/v3/tags", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = objectOf(request.query);
    const namespace = await resolveNamespace(
      principal.orgId,
      namespacePublicIdOf(query),
    );
    await authorize(request, "read", namespace);
    const name = stringField(query.name);
    const groupPublicId = stringField(query.group_id);
    const group =
      groupPublicId === undefined
        ? undefined
        : await deps.service.getGroup(principal.orgId, namespace.id, groupPublicId);
    const limit = limitOf(query.limit);
    const offset = offsetOf(query.offset);
    const [items, total] = await Promise.all([
      deps.service.listTags({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        ...(name === undefined ? {} : { name }),
        ...(group === undefined ? {} : { groupId: group.id }),
        limit,
        offset,
      }),
      deps.service.countTags(principal.orgId, namespace.id, name, group?.id),
    ]);
    const response: TagListResponse = {
      items: items.map((item) => tagDto(item, namespace.publicId)),
      total,
    };
    return response;
  });

  app.post("/v3/tags", { preHandler: authenticate }, async (request) => {
    const parsed = tagCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const namespace = await resolveNamespace(
      principal.orgId,
      namespacePublicIdOf(objectOf(request.body)),
    );
    await authorize(request, "write", namespace);
    await requireTagsEnabled(namespace.id);
    return tagDto(
      await deps.service.createTag({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        createdBy: principal.userId,
        groupPublicId: parsed.data.group_id,
        name: parsed.data.name,
      }),
      namespace.publicId,
    );
  });

  app.patch("/v3/tags/:id", { preHandler: authenticate }, async (request) => {
    const merged = { ...objectOf(request.query), ...objectOf(request.body) };
    const parsed = tagUpdateSchema.safeParse(merged);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const namespace = await resolveNamespace(principal.orgId, parsed.data.namespace_id);
    await authorize(request, "write", namespace);
    await requireTagsEnabled(namespace.id);
    return tagDto(
      await deps.service.updateTag({
        orgId: principal.orgId,
        namespaceId: namespace.id,
        publicId: paramOf(request, "id"),
        name: parsed.data.name,
        groupPublicId: parsed.data.group_id,
      }),
      namespace.publicId,
    );
  });

  app.delete("/v3/tags/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    const namespace = await resolveNamespace(
      principal.orgId,
      namespacePublicIdOf({
        ...objectOf(request.query),
        ...objectOf(request.body),
      }),
    );
    await authorize(request, "write", namespace);
    await requireTagsEnabled(namespace.id);
    await deps.service.deleteTag(
      principal.orgId,
      namespace.id,
      paramOf(request, "id"),
    );
    return reply.code(204).send();
  });

  app.get("/v3/documents/:id/tags", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const document = await deps.documents.getByPublicId(
      principal.orgId,
      paramOf(request, "id"),
    );
    await deps.authorizer.require({
      principal,
      action: "read",
      resourceType: "document",
      resourceId: document.id,
      namespaceId: document.namespaceId,
    });
    const tags = (await deps.service.tagsOfDocuments(principal.orgId, [document.id])).get(
      document.id,
    );
    const response: DocumentTagsResponse = { tag_ids: (tags ?? []).map((tag) => tag.publicId) };
    return response;
  });

  app.put("/v3/documents/:id/tags", { preHandler: authenticate }, async (request) => {
    const parsed = documentTagsSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    const document = await deps.documents.getByPublicId(
      principal.orgId,
      paramOf(request, "id"),
    );
    await deps.authorizer.require({
      principal,
      action: "write",
      resourceType: "document",
      resourceId: document.id,
      namespaceId: document.namespaceId,
    });
    await requireTagsEnabled(document.namespaceId);
    const tags = await deps.service.setDocumentTags({
      orgId: principal.orgId,
      namespaceId: document.namespaceId,
      documentId: document.id,
      tagPublicIds: parsed.data.tag_ids,
    });
    const response: DocumentTagsResponse = { tag_ids: tags.map((tag) => tag.publicId) };
    return response;
  });
}
