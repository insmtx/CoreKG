import {
  documentTagsSchema,
  tagCreateSchema,
  tagGroupCreateSchema,
  type DocumentTagsResponse,
  type TagGroupListResponse,
  type TagGroupResponse,
  type TagListResponse,
  type TagResponse,
  type TagTreeResponse,
} from "@corekg/contracts";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { DocumentService } from "../application/document-service.js";
import type { TagService } from "../application/tag-service.js";
import type { TagGroup, TagWithGroup } from "../domain/tag.js";
import type { AuthorizerLike, DocumentAuthenticator } from "./document.routes.js";

export interface TagRouteDeps {
  service: TagService;
  documents: DocumentService;
  authenticator: DocumentAuthenticator;
  authorizer: AuthorizerLike;
}

const invalid = (): AppError => new AppError("invalid_argument", 400, "invalid_request");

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

const groupDto = (group: TagGroup): TagGroupResponse => ({
  id: group.publicId,
  name: group.name,
  created_at: group.createdAt.toISOString(),
});

const tagDto = (tag: TagWithGroup): TagResponse => ({
  id: tag.publicId,
  name: tag.name,
  group_id: tag.groupPublicId,
  group_name: tag.groupName,
  created_at: tag.createdAt.toISOString(),
});

export function registerTagRoutes(app: AppServer, deps: TagRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.get("/v3/tag-groups", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const query = request.query as Record<string, unknown>;
    const name = typeof query.name === "string" ? query.name : undefined;
    const limit = limitOf(query.limit);
    const offset = offsetOf(query.offset);
    const [items, total] = await Promise.all([
      deps.service.listGroups({
        orgId: principal.orgId,
        ...(name === undefined ? {} : { name }),
        limit,
        offset,
      }),
      deps.service.countGroups(principal.orgId, name),
    ]);
    const response: TagGroupListResponse = { items: items.map(groupDto), total };
    return response;
  });

  app.post("/v3/tag-groups", { preHandler: authenticate }, async (request) => {
    const parsed = tagGroupCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    return groupDto(
      await deps.service.createGroup(principal.orgId, principal.userId, parsed.data.name),
    );
  });

  app.patch("/v3/tag-groups/:id", { preHandler: authenticate }, async (request) => {
    const parsed = tagGroupCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    return groupDto(
      await deps.service.renameGroup(
        principal.orgId,
        paramOf(request, "id"),
        parsed.data.name,
      ),
    );
  });

  app.delete("/v3/tag-groups/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    await deps.service.deleteGroup(principal.orgId, paramOf(request, "id"));
    return reply.code(204).send();
  });

  app.get("/v3/tags/tree", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const nodes = await deps.service.tree(principal.orgId);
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
    const query = request.query as Record<string, unknown>;
    const name = typeof query.name === "string" ? query.name : undefined;
    const groupPublicId = typeof query.group_id === "string" ? query.group_id : undefined;
    const group =
      groupPublicId === undefined
        ? undefined
        : await deps.service.getGroup(principal.orgId, groupPublicId);
    const limit = limitOf(query.limit);
    const offset = offsetOf(query.offset);
    const [items, total] = await Promise.all([
      deps.service.listTags({
        orgId: principal.orgId,
        ...(name === undefined ? {} : { name }),
        ...(group === undefined ? {} : { groupId: group.id }),
        limit,
        offset,
      }),
      deps.service.countTags(principal.orgId, name, group?.id),
    ]);
    const response: TagListResponse = { items: items.map(tagDto), total };
    return response;
  });

  app.post("/v3/tags", { preHandler: authenticate }, async (request) => {
    const parsed = tagCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    return tagDto(
      await deps.service.createTag({
        orgId: principal.orgId,
        createdBy: principal.userId,
        groupPublicId: parsed.data.group_id,
        name: parsed.data.name,
      }),
    );
  });

  app.patch("/v3/tags/:id", { preHandler: authenticate }, async (request) => {
    const parsed = tagCreateSchema.safeParse(request.body);
    if (!parsed.success) {
      throw invalid();
    }
    const principal = principalOf(request);
    return tagDto(
      await deps.service.updateTag({
        orgId: principal.orgId,
        publicId: paramOf(request, "id"),
        name: parsed.data.name,
        groupPublicId: parsed.data.group_id,
      }),
    );
  });

  app.delete("/v3/tags/:id", { preHandler: authenticate }, async (request, reply) => {
    const principal = principalOf(request);
    await deps.service.deleteTag(principal.orgId, paramOf(request, "id"));
    return reply.code(204).send();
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
      spaceId: document.spaceId,
    });
    const tags = await deps.service.setDocumentTags({
      orgId: principal.orgId,
      documentId: document.id,
      tagPublicIds: parsed.data.tag_ids,
    });
    const response: DocumentTagsResponse = { tag_ids: tags.map((tag) => tag.publicId) };
    return response;
  });
}
