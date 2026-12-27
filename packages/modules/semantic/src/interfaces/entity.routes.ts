import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { EntityService } from "../application/entity-service.js";
import {
  bodyNamespaceId,
  deleteReason,
  issueGraphReadContext,
  parseBody,
  pathParam,
  queryLimit,
  queryNamespacePublicId,
  queryString,
  requireNamespace,
  resolveNamespace,
  type Authenticator,
  type Authorizer,
  type NamespaceDirectory,
} from "./http.js";
import { addAliasBody, createEntityBody, updateNodeBody } from "./schemas.js";
import { aliasResponse, entityResponse } from "./serializers.js";

export interface EntityRouteDeps {
  entities: EntityService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  namespaceDirectory: NamespaceDirectory;
  gate?: NamespacePluginGate;
}

export function registerEntityRoutes(app: AppServer, deps: EntityRouteDeps): void {
  const gate = deps.gate ?? allowAllPluginGate;
  app.post("/v3/entities", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(createEntityBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      bodyNamespaceId(body),
    );
    await requireNamespace(deps.authorizer, caller, namespaceId, "write");
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const entity = await deps.entities.create({
      orgId: caller.orgId,
      namespaceId,
      class: body.class,
      name: body.name,
      createdBy: caller.userId,
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
      ...(body.aliases === undefined ? {} : { aliases: body.aliases }),
    });
    return entityResponse(entity);
  });

  app.get("/v3/entities", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const namespacePublicId = queryNamespacePublicId(request);
    if (namespacePublicId === undefined) {
      throw new AppError("invalid_argument", 400, "namespace_id is required");
    }
    const namespaceId = await resolveNamespace(deps.namespaceDirectory, caller.orgId, namespacePublicId);
    const ctx = await issueGraphReadContext(deps.authority, caller, namespaceId);
    const q = queryString(request, "q");
    const cursor = queryString(request, "cursor");
    const limit = queryLimit(request);
    const page = await deps.entities.list(ctx, {
      ...(q === undefined ? {} : { q }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    });
    return { items: page.items.map(entityResponse), nextCursor: page.nextCursor };
  });

  app.get("/v3/entities/:id/aliases", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const entity = await deps.entities.get(caller.orgId, publicId);
    const ctx = await issueGraphReadContext(deps.authority, caller, entity.namespaceId);
    const aliases = await deps.entities.listAliases(ctx, publicId);
    return { items: aliases.map(aliasResponse) };
  });

  app.post("/v3/entities/:id/aliases", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const body = parseBody(addAliasBody, request.body);
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const entity = await deps.entities.get(caller.orgId, publicId);
    await requireNamespace(deps.authorizer, caller, entity.namespaceId, "write");
    await gate.requireEnabled(entity.namespaceId, "semantic.graph");
    const alias = await deps.entities.addAlias({
      orgId: caller.orgId,
      namespaceId: entity.namespaceId,
      publicId,
      alias: body.alias,
      updatedBy: caller.userId,
      actorType: caller.kind,
      ...(body.source === undefined ? {} : { source: body.source }),
    });
    return aliasResponse(alias);
  });

  app.delete("/v3/entities/:id/aliases/:aliasId", { preHandler: deps.authenticator.authenticate }, async (request, reply) => {
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const aliasPublicId = pathParam(request, "aliasId");
    const entity = await deps.entities.get(caller.orgId, publicId);
    await requireNamespace(deps.authorizer, caller, entity.namespaceId, "write");
    await gate.requireEnabled(entity.namespaceId, "semantic.graph");
    await deps.entities.removeAlias({
      orgId: caller.orgId,
      namespaceId: entity.namespaceId,
      publicId,
      aliasPublicId,
      updatedBy: caller.userId,
      actorType: caller.kind,
    });
    return reply.code(204).send();
  });

  app.patch("/v3/entities/:id", { preHandler: deps.authenticator.authenticate }, async (request) => {
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const entity = await deps.entities.get(caller.orgId, publicId);
    await requireNamespace(deps.authorizer, caller, entity.namespaceId, "write");
    await gate.requireEnabled(entity.namespaceId, "semantic.graph");
    const body = parseBody(updateNodeBody, request.body);
    const updated = await deps.entities.update({
      orgId: caller.orgId,
      namespaceId: entity.namespaceId,
      publicId,
      updatedBy: caller.userId,
      actorType: caller.kind,
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.aliases === undefined ? {} : { aliases: body.aliases }),
      ...(body.class === undefined ? {} : { class: body.class }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
    });
    return entityResponse(updated);
  });

  app.delete("/v3/entities/:id", { preHandler: deps.authenticator.authenticate }, async (request, reply) => {
    const caller = deps.authenticator.principalOf(request);
    const publicId = pathParam(request, "id");
    const entity = await deps.entities.get(caller.orgId, publicId);
    await requireNamespace(deps.authorizer, caller, entity.namespaceId, "write");
    await gate.requireEnabled(entity.namespaceId, "semantic.graph");
    await deps.entities.delete({
      orgId: caller.orgId,
      namespaceId: entity.namespaceId,
      publicId,
      actorId: caller.userId,
      actorType: caller.kind,
      reason: deleteReason(request),
    });
    return reply.code(204).send();
  });
}
