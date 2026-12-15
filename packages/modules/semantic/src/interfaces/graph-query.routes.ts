import { AppError, type AppServer } from "@corekg/framework";
import type { AclAction } from "@corekg/shared";
import type { GraphQueryService } from "../application/graph-query-service.js";
import type { GraphDirection, GraphSubgraph } from "../application/graph-query-ports.js";
import type { GraphService } from "../application/graph-service.js";
import type { KnowledgeGraph } from "../domain/graph.js";
import {
  type Authenticator,
  type Authorizer,
  parseBody,
  queryDate,
  queryLimit,
  queryString,
} from "./http.js";
import { graphQueryBody } from "./schemas.js";
import {
  entityResponse,
  graphEvidenceResponse,
  relationResponse,
} from "./serializers.js";

export interface GraphQueryRouteDeps {
  graphs: GraphService;
  query: GraphQueryService;
  authenticator: Authenticator;
  authorizer: Authorizer;
}

export function registerGraphQueryRoutes(app: AppServer, deps: GraphQueryRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const load = async (
    request: Parameters<typeof principalOf>[0],
    action: AclAction,
  ): Promise<KnowledgeGraph> => {
    const { id } = request.params as { id: string };
    const graph = await deps.graphs.get(principalOf(request).orgId, id);
    await deps.authorizer.require({
      principal: principalOf(request),
      action,
      resourceType: "space",
      resourceId: graph.namespaceId,
      namespaceId: graph.namespaceId,
    });
    return graph;
  };

  app.get("/v3/graphs/:id/nodes", { preHandler: authenticate }, async (request) => {
    const graph = await load(request, "read");
    const page = await deps.query.listNodes(principalOf(request).orgId, graph.publicId, {
      q: queryString(request, "q"),
      tagId: positiveInt(request, "tag_id"),
      cursor: queryString(request, "cursor"),
      limit: queryLimit(request) ?? 50,
    });
    return { items: page.items.map(entityResponse), nextCursor: page.nextCursor };
  });

  app.get("/v3/graphs/:id/nodes/:nodeId", { preHandler: authenticate }, async (request) => {
    const graph = await load(request, "read");
    const { nodeId } = request.params as { nodeId: string };
    const detail = await deps.query.node(principalOf(request).orgId, graph.publicId, nodeId);
    return {
      ...entityResponse(detail.node),
      outgoing: detail.outgoing.map(relationResponse),
      incoming: detail.incoming.map(relationResponse),
      evidence: detail.evidence.map(graphEvidenceResponse),
    };
  });

  app.get(
    "/v3/graphs/:id/nodes/:nodeId/neighbors",
    { preHandler: authenticate },
    async (request) => {
      const graph = await load(request, "read");
      const { nodeId } = request.params as { nodeId: string };
      const limit = optionalInt(request, "limit", 1, 500) ?? 200;
      const subgraph = await deps.query.neighbors(
        principalOf(request).orgId,
        graph.publicId,
        nodeId,
        {
          depth: optionalInt(request, "depth", 1, 3),
          direction: direction(request),
          edgeTypeId: positiveInt(request, "edge_type_id") ?? null,
          asOf: queryDate(request, "as_of") ?? null,
          limit,
        },
      );
      return subgraphBody(subgraph);
    },
  );

  app.get("/v3/graphs/:id/relations", { preHandler: authenticate }, async (request) => {
    const graph = await load(request, "read");
    const page = await deps.query.listRelations(principalOf(request).orgId, graph.publicId, {
      subject: queryString(request, "subject"),
      object: queryString(request, "object"),
      typeId: positiveInt(request, "type_id"),
      q: queryString(request, "q"),
      cursor: queryString(request, "cursor"),
      limit: queryLimit(request) ?? 50,
    });
    return { items: page.items.map(relationResponse), nextCursor: page.nextCursor };
  });

  app.post("/v3/graphs/:id/query", { preHandler: authenticate }, async (request) => {
    const graph = await load(request, "read");
    const body = parseBody(graphQueryBody, request.body);
    const subgraph = await deps.query.neighbors(
      principalOf(request).orgId,
      graph.publicId,
      body.start,
      {
        depth: body.depth,
        direction: body.direction,
        edgeTypeId: body.edge_type_id ?? null,
        asOf: body.as_of ?? null,
        limit: body.limit,
      },
    );
    return subgraphBody(subgraph);
  });
}

function subgraphBody(subgraph: GraphSubgraph) {
  return {
    nodes: subgraph.nodes.map(entityResponse),
    edges: subgraph.edges.map(relationResponse),
  };
}

function positiveInt(
  request: Parameters<typeof queryString>[0],
  field: string,
): number | undefined {
  const raw = queryString(request, field);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new AppError("invalid_argument", 400, `${field} must be a positive integer`);
  }
  return value;
}

function optionalInt(
  request: Parameters<typeof queryString>[0],
  field: string,
  min: number,
  max: number,
): number | undefined {
  const value = positiveInt(request, field);
  if (value === undefined) return undefined;
  if (value < min || value > max) {
    throw new AppError("invalid_argument", 400, `${field} must be ${min}..${max}`);
  }
  return value;
}

function direction(request: Parameters<typeof queryString>[0]): GraphDirection | undefined {
  const raw = queryString(request, "direction");
  if (raw === undefined) return undefined;
  if (raw === "out" || raw === "in" || raw === "both") {
    return raw;
  }
  throw new AppError("invalid_argument", 400, "direction must be out, in or both");
}
