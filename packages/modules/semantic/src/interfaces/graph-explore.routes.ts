import {
  graphBulkRequestSchema,
  graphPathsRequestSchema,
  graphSubgraphRequestSchema,
} from "@corekg/contracts";
import {
  allowAllPluginGate,
  AppError,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { GraphBulkService } from "../application/graph-bulk-service.js";
import type { GraphExportService } from "../application/graph-export-service.js";
import { graphExportCsv } from "../application/graph-export-service.js";
import type { GraphPathService } from "../application/graph-path-service.js";
import type { GraphService } from "../application/graph-service.js";
import type { KnowledgeGraph } from "../domain/graph.js";
import {
  issueGraphReadContext,
  parseBody,
  pathParam,
  queryString,
  type Authenticator,
  type Authorizer,
} from "./http.js";
import { entityResponse, relationResponse } from "./serializers.js";

export interface GraphExploreRouteDeps {
  paths: GraphPathService;
  bulk: GraphBulkService;
  exports: GraphExportService;
  graphs: GraphService;
  authenticator: Authenticator;
  authorizer: Authorizer;
  authority: GraphReadContextAuthority;
  /** Capability gate for bulk writes; exploration/export reads stay open. */
  gate?: NamespacePluginGate;
}

/** Task 3.1 exploration, bulk operations and export over one graph. */
export function registerGraphExploreRoutes(app: AppServer, deps: GraphExploreRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const gate = deps.gate ?? allowAllPluginGate;

  const loadGraph = async (request: Parameters<typeof principalOf>[0]): Promise<KnowledgeGraph> => {
    const caller = principalOf(request);
    return deps.graphs.get(caller.orgId, pathParam(request, "id"));
  };

  // Reads: explicit space-read authorization plus the fail-closed capability.
  const loadRead = async (request: Parameters<typeof principalOf>[0]) => {
    const caller = principalOf(request);
    const graph = await loadGraph(request);
    await deps.authorizer.require({
      principal: caller,
      action: "read",
      resourceType: "space",
      resourceId: graph.namespaceId,
      namespaceId: graph.namespaceId,
    });
    const ctx = await issueGraphReadContext(deps.authority, caller, graph.namespaceId);
    return { graph, ctx };
  };

  const loadWrite = async (request: Parameters<typeof principalOf>[0]): Promise<KnowledgeGraph> => {
    const caller = principalOf(request);
    const graph = await loadGraph(request);
    await deps.authorizer.require({
      principal: caller,
      action: "write",
      resourceType: "space",
      resourceId: graph.namespaceId,
      namespaceId: graph.namespaceId,
    });
    await gate.requireEnabled(graph.namespaceId, "semantic.graph");
    return graph;
  };

  app.post("/v3/graphs/:id/paths", { preHandler: authenticate }, async (request) => {
    const { graph, ctx } = await loadRead(request);
    const body = parseBody(graphPathsRequestSchema, request.body);
    // recorded_as_of is schema-validated but a no-op: relation/entity rows
    // carry no revision history (same limitation as node timelines).
    const result = await deps.paths.paths(ctx, graph.publicId, {
      from: body.from,
      to: body.to,
      maxDepth: body.max_depth,
      limit: body.limit,
      direction: body.direction,
      edgeTypeId: body.edge_type_id ?? null,
      asOf: body.as_of === undefined ? null : new Date(body.as_of),
    });
    return {
      paths: result.paths.map((path) => ({
        nodes: path.nodes.map(entityResponse),
        edges: path.edges.map(relationResponse),
        length: path.length,
      })),
      truncated: result.truncated,
    };
  });

  app.post("/v3/graphs/:id/subgraph", { preHandler: authenticate }, async (request) => {
    const { graph, ctx } = await loadRead(request);
    const body = parseBody(graphSubgraphRequestSchema, request.body);
    const result = await deps.paths.subgraph(ctx, graph.publicId, {
      startIds: body.start_ids,
      depth: body.depth,
      direction: body.direction,
      edgeTypeId: body.edge_type_id ?? null,
      tagIds: body.tag_ids,
      asOf: body.as_of === undefined ? null : new Date(body.as_of),
      limit: body.limit,
    });
    return {
      nodes: result.nodes.map(entityResponse),
      edges: result.edges.map(relationResponse),
      truncated: result.truncated,
    };
  });

  app.post("/v3/graphs/:id/bulk/preview", { preHandler: authenticate }, async (request) => {
    const graph = await loadWrite(request);
    const body = parseBody(graphBulkRequestSchema, request.body);
    const result = await deps.bulk.preview({
      orgId: graph.orgId,
      namespaceId: graph.namespaceId,
      op: body.op,
      targetType: body.target_type,
      ids: body.ids,
      ...(body.patch === undefined ? {} : { patch: body.patch }),
    });
    return {
      op: result.op,
      target_type: result.targetType,
      items: result.items.map((item) => ({
        public_id: item.publicId,
        executable: item.executable,
        code: item.code,
        message: item.message,
        affected: item.affected.map(snakeAffected),
      })),
    };
  });

  app.post("/v3/graphs/:id/bulk", { preHandler: authenticate }, async (request) => {
    const graph = await loadWrite(request);
    const caller = principalOf(request);
    const body = parseBody(graphBulkRequestSchema, request.body);
    const result = await deps.bulk.execute({
      orgId: graph.orgId,
      namespaceId: graph.namespaceId,
      op: body.op,
      targetType: body.target_type,
      ids: body.ids,
      actorId: caller.userId,
      actorType: caller.kind,
      ...(body.patch === undefined ? {} : { patch: body.patch }),
      ...(body.mode === undefined ? {} : { mode: body.mode }),
    });
    return {
      succeeded: result.succeeded,
      failed: result.failed.map((item) => ({
        public_id: item.publicId,
        code: item.code,
        message: item.message,
        affected: item.affected.map(snakeAffected),
      })),
    };
  });

  app.get("/v3/graphs/:id/export", { preHandler: authenticate }, async (request, reply) => {
    const format = queryString(request, "format") ?? "json";
    if (format !== "json" && format !== "csv") {
      throw new AppError("invalid_argument", 400, "format must be json or csv");
    }
    const { graph, ctx } = await loadRead(request);
    const document = await deps.exports.document(ctx, graph.publicId);
    if (format === "csv") {
      return reply
        .type("text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="graph-${graph.publicId}.csv"`)
        .send(graphExportCsv(document));
    }
    return document;
  });
}

function snakeAffected(item: { targetType: string; publicId: string; reasons: string[] }) {
  return { target_type: item.targetType, public_id: item.publicId, reasons: item.reasons };
}
