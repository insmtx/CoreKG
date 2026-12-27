import {
  graphImportBulkSchema,
  graphImportPreviewSchema,
} from "@corekg/contracts";
import {
  allowAllPluginGate,
  AppError,
  readImportMultipart,
  readImportText,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { AclAction } from "@corekg/shared";
import type { GraphImportService } from "../application/graph-import-service.js";
import type { GraphOntologyService } from "../application/graph-ontology-service.js";
import type { GraphService } from "../application/graph-service.js";
import type { GraphTemplate } from "../application/graph-ports.js";
import type { EntityService } from "../application/entity-service.js";
import type { RelationService } from "../application/relation-service.js";
import type { OntologyPropertyInput } from "../application/ports.js";
import type { KnowledgeGraph } from "../domain/graph.js";
import {
  type Authenticator,
  type Authorizer,
  type NamespaceDirectory,
  type ReadableNamespaces,
  parseBody,
  pathParam,
  queryLimit,
  queryNamespacePublicId,
  queryString,
  resolveNamespace,
} from "./http.js";
import {
  createEdgeBody,
  createGraphBody,
  createGraphRelationBody,
  createNodeBody,
  createTagBody,
  graphTemplateBody,
  updateEdgeBody,
  updateGraphBody,
  updateGraphRelationBody,
  updateNodeBody,
  updateTagBody,
} from "./schemas.js";
import { edgeResponse, entityResponse, graphResponse, relationResponse, tagResponse } from "./serializers.js";

export interface GraphRouteDeps {
  graphs: GraphService;
  ontology: GraphOntologyService;
  entities: EntityService;
  relations: RelationService;
  imports: GraphImportService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  namespaceDirectory: NamespaceDirectory;
  readableNamespaces: ReadableNamespaces;
  /** Capability gate for every graph write; reads stay open. */
  gate?: NamespacePluginGate;
}

export function registerGraphRoutes(app: AppServer, deps: GraphRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  const authorize = async (
    request: Parameters<typeof principalOf>[0],
    graph: KnowledgeGraph,
    action: AclAction,
  ): Promise<void> => {
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType: "space",
      resourceId: graph.namespaceId,
      namespaceId: graph.namespaceId,
    });
    if (action !== "read") {
      await gate.requireEnabled(graph.namespaceId, "semantic.graph");
    }
  };

  const loadGraph = async (
    request: Parameters<typeof principalOf>[0],
    action: AclAction,
  ): Promise<KnowledgeGraph> => {
    const { id } = request.params as { id: string };
    const graph = await deps.graphs.get(principalOf(request).orgId, id);
    await authorize(request, graph, action);
    return graph;
  };

  app.post("/v3/graphs", { preHandler: authenticate }, async (request) => {
    const body = parseBody(createGraphBody, request.body);
    const caller = principalOf(request);
    const namespaceId = await resolveNamespace(
      deps.namespaceDirectory,
      caller.orgId,
      body.namespace_id,
    );
    await deps.authorizer.require({
      principal: caller,
      action: "write",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    await gate.requireEnabled(namespaceId, "semantic.graph");
    const graph = await deps.graphs.create({
      orgId: caller.orgId,
      namespaceId,
      namespacePublicId: body.namespace_id,
      name: body.name,
      description: body.description ?? "",
      createdBy: caller.userId,
      template: body.template === undefined ? undefined : normalizeTemplate(body.template),
    });
    return graphResponse(graph);
  });

  app.get("/v3/graphs", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const readable = await deps.readableNamespaces.readNamespaceIds(caller);
    const namespacePublicId = queryNamespacePublicId(request);
    const namespaceIds =
      namespacePublicId === undefined
        ? readable
        : await resolveListedNamespace(
            deps.namespaceDirectory,
            caller.orgId,
            namespacePublicId,
            readable,
          );
    const page = await deps.graphs.list({
      orgId: caller.orgId,
      namespaceIds,
      cursor: queryString(request, "cursor"),
      limit: queryLimit(request) ?? 50,
    });
    return { items: page.items.map(graphResponse), nextCursor: page.nextCursor };
  });

  app.get("/v3/graphs/:id", { preHandler: authenticate }, async (request) => {
    return graphResponse(await loadGraph(request, "read"));
  });

  app.patch("/v3/graphs/:id", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(updateGraphBody, request.body);
    const updated = await deps.graphs.update(graph.orgId, graph.publicId, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.prevent_self_review === undefined ? {} : { preventSelfReview: body.prevent_self_review }),
      ...(body.require_reviewer_role === undefined ? {} : { requireReviewerRole: body.require_reviewer_role }),
    });
    return graphResponse(updated);
  });

  app.delete("/v3/graphs/:id", { preHandler: authenticate }, async (request, reply) => {
    const graph = await loadGraph(request, "delete");
    await deps.graphs.archive(graph.orgId, graph.publicId);
    return reply.status(204).send();
  });

  // ---- tags (ontology classes) ----

  app.get("/v3/graphs/:id/tags", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "read");
    const view = await deps.ontology.view(graph.orgId, graph.publicId);
    return {
      version: view.version,
      items: view.tags.map((item) => tagResponse(item.tag, item.properties)),
    };
  });

  app.post("/v3/graphs/:id/tags", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(createTagBody, request.body);
    const created = await deps.ontology.createTag({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      name: body.name,
      description: body.description ?? "",
      properties: normalizeProperties(body.properties),
      actorId: principalOf(request).userId,
    });
    return tagResponse(created.tag, created.properties);
  });

  app.patch("/v3/graphs/:id/tags/:tagId", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(updateTagBody, request.body);
    const updated = await deps.ontology.updateTag({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      tagId: pathId(request, "tagId"),
      name: body.name,
      description: body.description,
      properties: body.properties === undefined ? undefined : normalizeProperties(body.properties),
      actorId: principalOf(request).userId,
    });
    return tagResponse(updated.tag, updated.properties);
  });

  app.delete("/v3/graphs/:id/tags/:tagId", { preHandler: authenticate }, async (request, reply) => {
    const graph = await loadGraph(request, "write");
    await deps.ontology.deleteTag({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      tagId: pathId(request, "tagId"),
      actorId: principalOf(request).userId,
    });
    return reply.status(204).send();
  });

  // ---- edges (ontology relations) ----

  app.get("/v3/graphs/:id/edges", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "read");
    const view = await deps.ontology.view(graph.orgId, graph.publicId);
    return { version: view.version, items: view.edges.map(edgeResponse) };
  });

  app.post("/v3/graphs/:id/edges", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(createEdgeBody, request.body);
    const created = await deps.ontology.createEdge({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      name: body.name,
      subjectTagId: body.source_tag_id ?? null,
      objectTagId: body.target_tag_id ?? null,
      actorId: principalOf(request).userId,
    });
    return edgeResponse(created);
  });

  app.patch("/v3/graphs/:id/edges/:edgeId", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(updateEdgeBody, request.body);
    const updated = await deps.ontology.updateEdge({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      edgeId: pathId(request, "edgeId"),
      subjectTagId: body.source_tag_id ?? null,
      objectTagId: body.target_tag_id ?? null,
      actorId: principalOf(request).userId,
    });
    return edgeResponse(updated);
  });

  app.delete("/v3/graphs/:id/edges/:edgeId", { preHandler: authenticate }, async (request, reply) => {
    const graph = await loadGraph(request, "write");
    await deps.ontology.deleteEdge({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      edgeId: pathId(request, "edgeId"),
      actorId: principalOf(request).userId,
    });
    return reply.status(204).send();
  });

  // ---- manual nodes/edges: author edits publish immediately ----。

  app.post("/v3/graphs/:id/nodes", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(createNodeBody, request.body);
    const view = await deps.ontology.view(graph.orgId, graph.publicId);
    if (!view.tags.some((item) => item.tag.id === body.tag_id)) {
      throw new AppError("invalid_argument", 400, "unknown tag");
    }
    const caller = principalOf(request);
    const entity = await deps.entities.create({
      orgId: graph.orgId,
      namespaceId: graph.namespaceId,
      classId: body.tag_id,
      name: body.name,
      createdBy: caller.userId,
      status: "published",
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
    });
    return entityResponse(entity);
  });

  app.post("/v3/graphs/:id/relations", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(createGraphRelationBody, request.body);
    const view = await deps.ontology.view(graph.orgId, graph.publicId);
    if (!view.edges.some((edge) => edge.id === body.type_id)) {
      throw new AppError("invalid_argument", 400, "unknown edge type");
    }
    const caller = principalOf(request);
    const [subject, object] = await Promise.all([
      deps.entities.get(graph.orgId, body.subject),
      deps.entities.get(graph.orgId, body.object),
    ]);
    if (subject.namespaceId !== graph.namespaceId || object.namespaceId !== graph.namespaceId) {
      throw new AppError("not_found", 404, "node not found");
    }
    const relation = await deps.relations.create({
      orgId: graph.orgId,
      namespaceId: graph.namespaceId,
      subjectId: subject.id,
      relationTypeId: body.type_id,
      objectId: object.id,
      createdBy: caller.userId,
      status: "published",
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      ...(body.valid_from === undefined ? {} : { validFrom: body.valid_from }),
      ...(body.valid_to === undefined ? {} : { validTo: body.valid_to }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
      ...(body.confidence === undefined ? {} : { confidence: body.confidence }),
    });
    return relationResponse(relation);
  });

  app.patch("/v3/graphs/:id/nodes/:nodeId", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const caller = principalOf(request);
    const body = parseBody(updateNodeBody, request.body);
    const updated = await deps.entities.update({
      orgId: graph.orgId,
      namespaceId: graph.namespaceId,
      publicId: pathParam(request, "nodeId"),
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

  app.patch("/v3/graphs/:id/relations/:relationId", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const caller = principalOf(request);
    const body = parseBody(updateGraphRelationBody, request.body);
    const updated = await deps.relations.update({
      orgId: graph.orgId,
      namespaceId: graph.namespaceId,
      publicId: pathParam(request, "relationId"),
      updatedBy: caller.userId,
      actorType: caller.kind,
      ...(body.type_id === undefined ? {} : { relationTypeId: body.type_id }),
      ...(body.properties === undefined ? {} : { properties: body.properties }),
      // Contracts carry ISO strings; the service takes Dates.
      ...(body.valid_from === undefined ? {} : { validFrom: new Date(body.valid_from) }),
      ...(body.valid_to === undefined ? {} : { validTo: body.valid_to === null ? null : new Date(body.valid_to) }),
      ...(body.visibility === undefined ? {} : { visibility: body.visibility }),
    });
    return relationResponse(updated);
  });

  app.post("/v3/graphs/:id/template", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(graphTemplateBody, request.body);
    await deps.ontology.applyTemplates({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      template: normalizeTemplate(body),
      actorId: principalOf(request).userId,
    });
    return { version: (await deps.graphs.get(graph.orgId, graph.publicId)).ontologyVersion };
  });

  // ---- smart import: preview reads the model, bulk writes one transaction ----

  app.post("/v3/graphs/:id/import/preview", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    if (request.isMultipart()) {
      const { file } = await readImportMultipart(request, { errorPrefix: "graph_import" });
      const text = await readImportText(file.name, file.body, { errorPrefix: "graph_import" });
      return deps.imports.preview({
        orgId: graph.orgId,
        graphPublicId: graph.publicId,
        text,
      });
    }
    const body = parseBody(graphImportPreviewSchema, request.body);
    return deps.imports.preview({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      text: body.text,
    });
  });

  app.post("/v3/graphs/:id/import/bulk", { preHandler: authenticate }, async (request) => {
    const graph = await loadGraph(request, "write");
    const body = parseBody(graphImportBulkSchema, request.body);
    return deps.imports.bulkCreate({
      orgId: graph.orgId,
      graphPublicId: graph.publicId,
      actorId: principalOf(request).userId,
      items: body.items,
    });
  });
}

async function resolveListedNamespace(
  directory: NamespaceDirectory,
  orgId: number,
  publicId: string,
  readable: number[],
): Promise<number[]> {
  const namespaceId = await resolveNamespace(directory, orgId, publicId);
  return readable.includes(namespaceId) ? [namespaceId] : [];
}

function normalizeTemplate(template: {
  tags: Array<{
    name: string;
    description?: string | undefined;
    properties?: Array<{
      name: string;
      type: "string" | "number" | "time" | "bool";
      required?: boolean | undefined;
    }> | undefined;
  }>;
  edges: Array<{ name: string; source?: string | undefined; target?: string | undefined }>;
}): GraphTemplate {
  return {
    tags: template.tags.map((tag) => ({
      name: tag.name,
      ...(tag.description === undefined ? {} : { description: tag.description }),
      properties: normalizeProperties(tag.properties),
    })),
    edges: template.edges,
  };
}

function normalizeProperties(
  properties:
    | Array<{
        name: string;
        type: "string" | "number" | "time" | "bool";
        required?: boolean | undefined;
      }>
    | undefined,
): OntologyPropertyInput[] {
  return (properties ?? []).map((property) => ({
    name: property.name,
    type: property.type,
    required: property.required ?? false,
  }));
}

function pathId(request: { params: unknown }, field: string): number {
  const value = Number((request.params as Record<string, string>)[field]);
  if (!Number.isInteger(value) || value <= 0) {
    throw new AppError("invalid_argument", 400, `${field} must be a positive integer`);
  }
  return value;
}
