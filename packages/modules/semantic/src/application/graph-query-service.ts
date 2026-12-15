import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { GraphRepository } from "./graph-ports.js";
import type {
  GraphDirection,
  GraphNodeDetail,
  GraphQueryRepository,
  GraphSubgraph,
  NeighborInput,
} from "./graph-query-ports.js";
import type { Page } from "./ports.js";
import { requireGraph } from "./graph-service.js";

export const MAX_DEPTH = 3;
export const MAX_TRAVERSAL_NODES = 500;

export class GraphQueryService {
  constructor(
    private readonly graphs: GraphRepository,
    private readonly query: GraphQueryRepository,
  ) {}

  async listNodes(
    orgId: Id,
    graphPublicId: string,
    input: { q: string | undefined; tagId: Id | undefined; cursor: string | undefined; limit: number },
  ): Promise<Page<Entity>> {
    const graph = await requireGraph(this.graphs, orgId, graphPublicId);
    return this.query.listNodes({
      orgId,
      namespaceId: graph.namespaceId,
      q: input.q,
      tagId: input.tagId,
      cursor: input.cursor,
      limit: clampLimit(input.limit, 200),
    });
  }

  async node(orgId: Id, graphPublicId: string, publicId: string): Promise<GraphNodeDetail> {
    const graph = await requireGraph(this.graphs, orgId, graphPublicId);
    const node = await this.query.findNode(orgId, graph.namespaceId, publicId);
    if (node === undefined) {
      throw new AppError("not_found", 404, "node not found");
    }
    const { outgoing, incoming } = await this.query.relationsForNode({
      orgId,
      namespaceId: graph.namespaceId,
      entityId: node.id,
      asOf: null,
    });
    const evidence = await this.query.evidenceFor({
      orgId,
      namespaceId: graph.namespaceId,
      targets: [
        { type: "entity", id: node.id },
        ...[...outgoing, ...incoming].map((relation) => ({
          type: "relation" as const,
          id: relation.id,
        })),
      ],
    });
    return { node, outgoing, incoming, evidence };
  }

  async listRelations(
    orgId: Id,
    graphPublicId: string,
    input: {
      subject: string | undefined;
      object: string | undefined;
      typeId: Id | undefined;
      q: string | undefined;
      cursor: string | undefined;
      limit: number;
    },
  ): Promise<Page<Relation>> {
    const graph = await requireGraph(this.graphs, orgId, graphPublicId);
    return this.query.listRelations({
      orgId,
      namespaceId: graph.namespaceId,
      subject: input.subject,
      object: input.object,
      typeId: input.typeId,
      q: input.q,
      cursor: input.cursor,
      limit: clampLimit(input.limit, 200),
    });
  }

  async neighbors(
    orgId: Id,
    graphPublicId: string,
    nodePublicId: string,
    input: {
      depth: number | undefined;
      direction: GraphDirection | undefined;
      edgeTypeId: Id | null;
      asOf: Date | null;
      limit: number | undefined;
    },
  ): Promise<GraphSubgraph> {
    const graph = await requireGraph(this.graphs, orgId, graphPublicId);
    const node = await this.query.findNode(orgId, graph.namespaceId, nodePublicId);
    if (node === undefined) {
      throw new AppError("not_found", 404, "node not found");
    }
    const depth = input.depth ?? 1;
    if (!Number.isInteger(depth) || depth < 1 || depth > MAX_DEPTH) {
      throw new AppError("invalid_argument", 400, `depth must be 1..${MAX_DEPTH}`);
    }
    const limit = clampLimit(input.limit ?? 200, MAX_TRAVERSAL_NODES);
    const params: NeighborInput = {
      orgId,
      namespaceId: graph.namespaceId,
      nodeId: node.id,
      depth,
      direction: input.direction ?? "both",
      edgeTypeId: input.edgeTypeId,
      asOf: input.asOf,
      limit,
    };
    return this.query.neighbors(params);
  }
}

function clampLimit(limit: number, max: number): number {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new AppError("invalid_argument", 400, "limit must be a positive integer");
  }
  if (limit > max) {
    throw new AppError("invalid_argument", 400, `limit must be <= ${max}`);
  }
  return limit;
}
