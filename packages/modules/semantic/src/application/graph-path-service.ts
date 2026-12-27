import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { GraphRepository } from "./graph-ports.js";
import type {
  GraphDirection,
  GraphExploreRepository,
  GraphQueryRepository,
  GraphReadAcl,
} from "./graph-query-ports.js";
import { requireGraph } from "./graph-service.js";

export interface GraphPathResult {
  nodes: Entity[];
  edges: Relation[];
  /** Edge count; 0 for the from===to trivial path. */
  length: number;
}

/**
 * Task 3.1 bounded exploration: simple paths between two nodes and multi-start
 * subgraphs. Fail-closed context verification + SQL-pushed ACL live in the
 * explore repository; this service resolves endpoints, slices raw limit+1
 * rows and derives the `truncated` signal.
 */
export class GraphPathService {
  constructor(
    private readonly graphs: GraphRepository,
    private readonly explore: GraphExploreRepository,
    private readonly query: GraphQueryRepository,
    private readonly authority: GraphReadContextAuthority,
  ) {}

  private acl(ctx: AuthorizedGraphReadContext): GraphReadAcl {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return { readFilter, caller: ctx.caller };
  }

  async paths(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    input: {
      from: string;
      to: string;
      maxDepth: number;
      limit: number;
      direction: GraphDirection;
      edgeTypeId: Id | null;
      asOf: Date | null;
    },
  ): Promise<{ paths: GraphPathResult[]; truncated: boolean }> {
    const graph = await requireGraph(this.graphs, ctx?.orgId ?? 0, graphPublicId);
    const acl = this.acl(ctx);
    const [from, to] = await Promise.all([
      this.query.findNode(ctx.orgId, graph.namespaceId, input.from, acl),
      this.query.findNode(ctx.orgId, graph.namespaceId, input.to, acl),
    ]);
    if (from === undefined || to === undefined) {
      throw new AppError("not_found", 404, "node not found");
    }
    if (from.id === to.id) {
      return { paths: [{ nodes: [from], edges: [], length: 0 }], truncated: false };
    }
    const raw = await this.explore.paths({
      ...acl,
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      fromId: from.id,
      toId: to.id,
      maxDepth: input.maxDepth,
      limit: input.limit,
      direction: input.direction,
      edgeTypeId: input.edgeTypeId,
      asOf: input.asOf,
    });
    // Depth-cap paths may continue past max_depth, so they also signal truncation.
    const truncated = raw.length > input.limit || raw.some((path) => path.edges.length === input.maxDepth);
    return {
      paths: raw.slice(0, input.limit).map((path) => ({ ...path, length: path.edges.length })),
      truncated,
    };
  }

  async subgraph(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    input: {
      startIds: string[];
      depth: number;
      direction: GraphDirection;
      edgeTypeId: Id | null;
      tagIds: Id[] | undefined;
      asOf: Date | null;
      limit: number;
    },
  ): Promise<{ nodes: Entity[]; edges: Relation[]; truncated: boolean }> {
    const graph = await requireGraph(this.graphs, ctx?.orgId ?? 0, graphPublicId);
    const acl = this.acl(ctx);
    const starts = await Promise.all(
      input.startIds.map((publicId) => this.query.findNode(ctx.orgId, graph.namespaceId, publicId, acl)),
    );
    const startIds = new Set<Id>();
    for (const start of starts) {
      if (start === undefined) {
        throw new AppError("not_found", 404, "node not found");
      }
      startIds.add(start.id);
    }
    const raw = await this.explore.subgraph({
      ...acl,
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      startIds: [...startIds],
      depth: input.depth,
      direction: input.direction,
      edgeTypeId: input.edgeTypeId,
      tagIds: input.tagIds,
      asOf: input.asOf,
      limit: input.limit,
    });
    const truncated = raw.nodes.length > input.limit;
    const nodes = raw.nodes.slice(0, input.limit);
    const included = new Set(nodes.map((node) => node.id));
    // Returned edges are the induced subgraph: both endpoints must be included.
    const edges = raw.edges.filter(
      (edge) => included.has(edge.subjectId) && included.has(edge.objectId),
    );
    return { nodes, edges, truncated };
  }
}
