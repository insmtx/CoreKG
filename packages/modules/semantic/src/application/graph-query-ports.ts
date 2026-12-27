import type { Id } from "@corekg/shared";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { Fact } from "../domain/fact.js";
import type { KnowledgeEvent } from "../domain/event.js";
import type { KnowledgeGraph } from "../domain/graph.js";
import type { OntologyClass, OntologyProperty, OntologyRelation } from "../domain/ontology.js";
import type { EovViewMember } from "./graph-binding-ports.js";
import type { Page, ReadAcl } from "./ports.js";

export type GraphDirection = "out" | "in" | "both";

/**
 * The only ACL a graph read repository accepts: the server-side `ReadFilter`
 * and caller extracted from a verified `AuthorizedGraphReadContext` by the
 * service. Callers can never supply their own filter or visibility override.
 */
export type GraphReadAcl = ReadAcl;

/** Evidence read view: public ids only, internal bigints never leave the repo. */
export interface GraphEvidenceView {
  publicId: string;
  content: string;
  page: number | null;
  documentPublicId: string | null;
  passagePublicId: string | null;
  targetType: "entity" | "relation" | "fact" | "event";
  targetPublicId: string;
}

export interface GraphNodeDetail {
  node: Entity;
  outgoing: Relation[];
  incoming: Relation[];
  evidence: GraphEvidenceView[];
}

export interface GraphSubgraph {
  nodes: Entity[];
  edges: Relation[];
}

export interface NodeListInput extends GraphReadAcl {
  orgId: Id;
  namespaceId: Id;
  q: string | undefined;
  /** Any-of class filter; empty/undefined means all classes. */
  tagIds: Id[] | undefined;
  /**
   * Only nodes created at or before this instant. Entities have no revision
   * history yet, so this filters created_at, not historical existence.
   */
  asOf: Date | undefined;
  cursor: string | undefined;
  limit: number;
}

export interface RelationListInput extends GraphReadAcl {
  orgId: Id;
  namespaceId: Id;
  subject: string | undefined;
  object: string | undefined;
  typeId: Id | undefined;
  q: string | undefined;
  cursor: string | undefined;
  limit: number;
}

export interface NeighborInput extends GraphReadAcl {
  orgId: Id;
  namespaceId: Id;
  nodeId: Id;
  depth: number;
  direction: GraphDirection;
  edgeTypeId: Id | null;
  asOf: Date | null;
  /** Upper bound on reached nodes; exceeding it raises 400. */
  limit: number;
}

/** Two live relations with the same endpoints and type: a duplicate/conflict pair. */
export interface RelationConflictPair {
  a: Relation;
  b: Relation;
}

/** One processing record from `publish_records`, public ids only. */
export interface PublishRecordView {
  publicId: string;
  targetType: "entity" | "relation" | "fact" | "event";
  targetPublicId: string;
  version: number;
  action: string;
  actorPublicId: string | null;
  reason: string;
  createdAt: Date;
  /** Public EOV id; null for legacy records and unbound graphs. */
  effectiveOntologyPublicId: string | null;
  actorType: "user" | "api_key" | "system";
  auto: boolean;
  policyHash: string | null;
  restoredFromPublicId: string | null;
}

/** Read side of the graph. Every query filters by space, published status and ACL in SQL. */
export interface GraphQueryRepository {
  listNodes(input: NodeListInput): Promise<Page<Entity>>;
  findNode(orgId: Id, namespaceId: Id, publicId: string, acl: GraphReadAcl): Promise<Entity | undefined>;
  listRelations(input: RelationListInput): Promise<Page<Relation>>;
  relationsForNode(
    input: {
      orgId: Id;
      namespaceId: Id;
      entityId: Id;
      asOf: Date | null;
    } & GraphReadAcl,
  ): Promise<{ outgoing: Relation[]; incoming: Relation[] }>;
  neighbors(input: NeighborInput): Promise<GraphSubgraph>;
  evidenceFor(
    input: {
      orgId: Id;
      namespaceId: Id;
      targets: Array<{ type: "entity" | "relation" | "fact" | "event"; id: Id }>;
    } & GraphReadAcl,
  ): Promise<GraphEvidenceView[]>;
  relationConflicts(
    input: {
      orgId: Id;
      namespaceId: Id;
      subjectId: Id | undefined;
      limit: number;
    } & GraphReadAcl,
  ): Promise<RelationConflictPair[]>;
  publishRecordsFor(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: "entity" | "relation" | "fact" | "event";
    targetIds: Id[];
  }): Promise<PublishRecordView[]>;
}

// ---------------------------------------------------------------------------
// Task 3.1 exploration: bounded paths, multi-start subgraph, consistent export.
// Separate port so GraphQueryRepository fakes stay unchanged.
// ---------------------------------------------------------------------------

export interface GraphPathInput extends GraphReadAcl {
  orgId: Id;
  namespaceId: Id;
  fromId: Id;
  toId: Id;
  maxDepth: number;
  /** Raw rows returned are capped at limit + 1 so the service can detect truncation. */
  limit: number;
  direction: GraphDirection;
  edgeTypeId: Id | null;
  asOf: Date | null;
}

/** One simple path as full domain objects, ordered start -> end. */
export interface GraphPathRow {
  nodes: Entity[];
  edges: Relation[];
}

export interface GraphSubgraphInput extends GraphReadAcl {
  orgId: Id;
  namespaceId: Id;
  startIds: Id[];
  depth: number;
  direction: GraphDirection;
  edgeTypeId: Id | null;
  /** Any-of class filter restricting traversal AND returned nodes. */
  tagIds: Id[] | undefined;
  asOf: Date | null;
  /** Raw visible nodes returned are capped at limit + 1 for truncation detection. */
  limit: number;
}

export interface GraphExportInput extends GraphReadAcl {
  orgId: Id;
  namespaceId: Id;
  graph: KnowledgeGraph;
}

/** One exported entity plus its sorted alias strings. */
export interface GraphExportEntity {
  entity: Entity;
  aliases: string[];
}

/** One exported relation plus its logical type key (null on legacy rows). */
export interface GraphExportRelation {
  relation: Relation;
  typeKey: string | null;
}

/** Raw consistent snapshot the export service assembles into JSON/CSV. */
export interface GraphExportData {
  graph: KnowledgeGraph;
  entities: GraphExportEntity[];
  relations: GraphExportRelation[];
  facts: Fact[];
  events: KnowledgeEvent[];
  localTags: Array<{ tag: OntologyClass; properties: OntologyProperty[] }>;
  localEdges: OntologyRelation[];
  /** Bound EOV members excluding the graph-local layer; [] when unbound. */
  inheritedRefs: EovViewMember[];
}

/**
 * Read-only exploration repository. Every method pushes the verified ReadFilter
 * ACL + published/active + validity filters into SQL and runs under a
 * transaction-local statement_timeout; invisible rows never affect results.
 */
export interface GraphExploreRepository {
  paths(input: GraphPathInput): Promise<GraphPathRow[]>;
  subgraph(input: GraphSubgraphInput): Promise<GraphSubgraph>;
  export(input: GraphExportInput): Promise<GraphExportData>;
}
