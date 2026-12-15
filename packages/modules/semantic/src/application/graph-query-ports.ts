import type { Id } from "@corekg/shared";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { Page } from "./ports.js";

export type GraphDirection = "out" | "in" | "both";

export interface GraphEvidenceView {
  publicId: string;
  content: string;
  page: number | null;
  documentId: Id | null;
  passageId: Id | null;
  targetType: "entity" | "relation";
  targetId: Id;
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

export interface NodeListInput {
  orgId: Id;
  namespaceId: Id;
  q: string | undefined;
  tagId: Id | undefined;
  cursor: string | undefined;
  limit: number;
}

export interface RelationListInput {
  orgId: Id;
  namespaceId: Id;
  subject: string | undefined;
  object: string | undefined;
  typeId: Id | undefined;
  q: string | undefined;
  cursor: string | undefined;
  limit: number;
}

export interface NeighborInput {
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

/** Read side of the graph. Every query filters by space and published status in SQL. */
export interface GraphQueryRepository {
  listNodes(input: NodeListInput): Promise<Page<Entity>>;
  findNode(orgId: Id, namespaceId: Id, publicId: string): Promise<Entity | undefined>;
  listRelations(input: RelationListInput): Promise<Page<Relation>>;
  relationsForNode(input: {
    orgId: Id;
    namespaceId: Id;
    entityId: Id;
    asOf: Date | null;
  }): Promise<{ outgoing: Relation[]; incoming: Relation[] }>;
  neighbors(input: NeighborInput): Promise<GraphSubgraph>;
  evidenceFor(input: {
    orgId: Id;
    namespaceId: Id;
    targets: Array<{ type: "entity" | "relation"; id: Id }>;
  }): Promise<GraphEvidenceView[]>;
}
