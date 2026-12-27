import type { Id } from "@corekg/shared";

export type GraphStatus = "draft" | "active" | "archived";

/** Minimum namespace role required to approve/reject/publish (Task 2.5). */
export type GraphReviewerRole = "manager" | "owner";

/**
 * A graph view over one namespace. Entities and relations live in `namespaceId`; the
 * customer ontology in `ontologyId` holds the graph's tags and edge types.
 */
export interface KnowledgeGraph {
  id: Id;
  publicId: string;
  orgId: Id;
  namespaceId: Id;
  namespacePublicId: string;
  ontologyId: Id;
  ontologyPublicId: string;
  ontologyVersion: number;
  name: string;
  description: string;
  status: GraphStatus;
  /** Review separation config (Task 2.5); stage-2 auto-policy stays off. */
  preventSelfReview: boolean;
  requireReviewerRole: GraphReviewerRole;
  createdBy: Id | null;
  createdAt: Date;
  updatedAt: Date;
}
