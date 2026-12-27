import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { GraphRepository } from "./graph-ports.js";
import type {
  GraphDirection,
  GraphNodeDetail,
  GraphQueryRepository,
  GraphReadAcl,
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
    private readonly authority: GraphReadContextAuthority,
  ) {}

  /** Fail-closed: only a genuine issued context bound to this graph's space passes. */
  private acl(ctx: AuthorizedGraphReadContext, graph: { namespaceId: Id }): GraphReadAcl {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
    });
    return { readFilter, caller: ctx.caller };
  }

  /** Authenticity gate that stays fail-closed even for null/undefined contexts. */
  private authenticate(ctx: AuthorizedGraphReadContext): void {
    this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
  }

  async listNodes(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    input: {
      q: string | undefined;
      tagIds: Id[] | undefined;
      asOf: Date | undefined;
      cursor: string | undefined;
      limit: number;
    },
  ): Promise<Page<Entity>> {
    this.authenticate(ctx);
    const graph = await requireGraph(this.graphs, ctx.orgId, graphPublicId);
    return this.query.listNodes({
      ...this.acl(ctx, graph),
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      q: input.q,
      tagIds: input.tagIds,
      asOf: input.asOf,
      cursor: input.cursor,
      limit: clampLimit(input.limit, 200),
    });
  }

  async node(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    publicId: string,
  ): Promise<GraphNodeDetail> {
    this.authenticate(ctx);
    const graph = await requireGraph(this.graphs, ctx.orgId, graphPublicId);
    const acl = this.acl(ctx, graph);
    const node = await this.query.findNode(ctx.orgId, graph.namespaceId, publicId, acl);
    if (node === undefined) {
      throw new AppError("not_found", 404, "node not found");
    }
    const { outgoing, incoming } = await this.query.relationsForNode({
      ...acl,
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      entityId: node.id,
      asOf: null,
    });
    const evidence = await this.query.evidenceFor({
      ...acl,
      orgId: ctx.orgId,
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
    ctx: AuthorizedGraphReadContext,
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
    this.authenticate(ctx);
    const graph = await requireGraph(this.graphs, ctx.orgId, graphPublicId);
    return this.query.listRelations({
      ...this.acl(ctx, graph),
      orgId: ctx.orgId,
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
    ctx: AuthorizedGraphReadContext,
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
    this.authenticate(ctx);
    const graph = await requireGraph(this.graphs, ctx.orgId, graphPublicId);
    const acl = this.acl(ctx, graph);
    const node = await this.query.findNode(ctx.orgId, graph.namespaceId, nodePublicId, acl);
    if (node === undefined) {
      throw new AppError("not_found", 404, "node not found");
    }
    const depth = input.depth ?? 1;
    if (!Number.isInteger(depth) || depth < 1 || depth > MAX_DEPTH) {
      throw new AppError("invalid_argument", 400, `depth must be 1..${MAX_DEPTH}`);
    }
    const limit = clampLimit(input.limit ?? 200, MAX_TRAVERSAL_NODES);
    const params: NeighborInput = {
      ...acl,
      orgId: ctx.orgId,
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
