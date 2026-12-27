import type { Id } from "@corekg/shared";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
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
