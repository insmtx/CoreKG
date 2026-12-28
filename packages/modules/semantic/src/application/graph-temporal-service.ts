import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { Entity, EntityAlias } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { GraphRepository } from "./graph-ports.js";
import { requireGraph } from "./graph-service.js";
import type {
  GraphEvidenceView,
  GraphQueryRepository,
  GraphReadAcl,
} from "./graph-query-ports.js";
import type {
  EntityRepository,
  EventRepository,
  EventRevisionView,
  FactRepository,
  FactRevisionView,
} from "./ports.js";

export interface TemporalQuery {
  asOf?: Date;
  recordedAsOf?: Date;
}

/**
 * Node detail with knowledge summaries. Facts/events come from the revision
 * store's current cognition (or the cognition at `recorded_as_of`), so one
 * wire shape serves both axes.
 */
export interface TemporalNodeDetail {
  node: Entity;
  outgoing: Relation[];
  incoming: Relation[];
  evidence: GraphEvidenceView[];
  facts: FactRevisionView[];
  events: EventRevisionView[];
  aliases: EntityAlias[];
}

/**
 * Timeline of one node. Relations are current-only: relation revision history
 * is out of Task 1.4 scope (design §6.5 limitation).
 */
export interface NodeTimeline {
  facts: FactRevisionView[];
  events: EventRevisionView[];
  outgoing: Relation[];
  incoming: Relation[];
}

export class GraphTemporalService {
  constructor(
    private readonly graphs: GraphRepository,
    private readonly query: GraphQueryRepository,
    private readonly facts: FactRepository,
    private readonly events: EventRepository,
    private readonly entities: EntityRepository,
    private readonly authority: GraphReadContextAuthority,
  ) {}

  async nodeDetail(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    nodePublicId: string,
    input: TemporalQuery,
  ): Promise<TemporalNodeDetail> {
    const { graph, acl, node } = await this.load(ctx, graphPublicId, nodePublicId);
    const { outgoing, incoming } = await this.query.relationsForNode({
      ...acl,
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      entityId: node.id,
      asOf: input.asOf ?? null,
    });
    const facts = await this.factsOf(ctx.orgId, graph.namespaceId, node.id, input, acl);
    const events = await this.eventsOf(ctx.orgId, graph.namespaceId, node.id, input, acl);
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
        ...facts.map((fact) => ({ type: "fact" as const, id: fact.factId })),
        ...events.map((event) => ({ type: "event" as const, id: event.eventId })),
      ],
    });
    const aliases = await this.entities.listAliases(node.id);
    return { node, outgoing, incoming, evidence, facts, events, aliases };
  }

  async timeline(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    nodePublicId: string,
    input: TemporalQuery,
  ): Promise<NodeTimeline> {
    const { graph, acl, node } = await this.load(ctx, graphPublicId, nodePublicId);
    // Current-only relation window; facts/events honor both time axes.
    const { outgoing, incoming } = await this.query.relationsForNode({
      ...acl,
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      entityId: node.id,
      asOf: null,
    });
    const facts = await this.factsOf(ctx.orgId, graph.namespaceId, node.id, input, acl);
    const events = await this.eventsOf(ctx.orgId, graph.namespaceId, node.id, input, acl);
    return { facts, events, outgoing, incoming };
  }

  private async load(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    nodePublicId: string,
  ): Promise<{ graph: { namespaceId: Id }; acl: GraphReadAcl; node: Entity }> {
    this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    const graph = await requireGraph(this.graphs, ctx.orgId, graphPublicId);
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
    });
    const acl: GraphReadAcl = { readFilter, caller: ctx.caller };
    const node = await this.query.findNode(ctx.orgId, graph.namespaceId, nodePublicId, acl);
    if (node === undefined) throw new AppError("not_found", 404, "node not found");
    return { graph, acl, node };
  }

  private async factsOf(
    orgId: Id,
    namespaceId: Id,
    subjectId: Id,
    input: TemporalQuery,
    acl: GraphReadAcl,
  ): Promise<FactRevisionView[]> {
    const page = await this.facts.listRevisions({
      orgId,
      namespaceId,
      factId: undefined,
      subjectId,
      predicate: undefined,
      asOf: input.asOf,
      recordedAsOf: input.recordedAsOf,
      history: false,
      includeDeprecated: false,
      cursor: undefined,
      // shortcut: fixed 200-row cap per node; paginate when nodes exceed it.
      limit: 200,
      ...acl,
    });
    return page.items;
  }

  private async eventsOf(
    orgId: Id,
    namespaceId: Id,
    subjectId: Id,
    input: TemporalQuery,
    acl: GraphReadAcl,
  ): Promise<EventRevisionView[]> {
    const page = await this.events.listRevisions({
      orgId,
      namespaceId,
      eventId: undefined,
      subjectId,
      asOf: input.asOf,
      recordedAsOf: input.recordedAsOf,
      history: false,
      includeDeprecated: false,
      cursor: undefined,
      // shortcut: fixed 200-row cap per node; paginate when nodes exceed it.
      limit: 200,
      ...acl,
    });
    return page.items;
  }
}
