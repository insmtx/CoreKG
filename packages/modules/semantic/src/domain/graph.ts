import type { Id } from "@corekg/shared";

export type GraphStatus = "draft" | "active" | "archived";

/**
 * A graph view over one space. Entities and relations live in `spaceId`; the
 * customer ontology in `ontologyId` holds the graph's tags and edge types.
 */
export interface KnowledgeGraph {
  id: Id;
  publicId: string;
  orgId: Id;
  spaceId: Id;
  spacePublicId: string;
  ontologyId: Id;
  ontologyPublicId: string;
  ontologyVersion: number;
  name: string;
  description: string;
  status: GraphStatus;
  createdBy: Id | null;
  createdAt: Date;
  updatedAt: Date;
}
