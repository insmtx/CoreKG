import type { Id } from "@corekg/shared";
import type { KnowledgeGraph, GraphReviewerRole, GraphStatus } from "../domain/graph.js";
import type { EovBindingRepository } from "./graph-binding-ports.js";
import type {
  EntityRepository,
  OntologyRepository,
  OntologyPropertyInput,
  Page,
  RelationRepository,
} from "./ports.js";

export interface NewGraph {
  orgId: Id;
  namespaceId: Id;
  ontologyId: Id;
  name: string;
  description: string;
  createdBy: Id;
}

export interface GraphRepository {
  insert(input: NewGraph): Promise<KnowledgeGraph>;
  findByPublicId(orgId: Id, publicId: string): Promise<KnowledgeGraph | undefined>;
  findByOrgName(orgId: Id, name: string): Promise<KnowledgeGraph | undefined>;
  findByNamespaceId(namespaceId: Id): Promise<KnowledgeGraph | undefined>;
  list(input: {
    orgId: Id;
    namespaceIds: Id[];
    cursor: string | undefined;
    limit: number;
  }): Promise<Page<KnowledgeGraph>>;
  update(input: {
    orgId: Id;
    publicId: string;
    name: string | undefined;
    description: string | undefined;
    status: GraphStatus | undefined;
    preventSelfReview: boolean | undefined;
    requireReviewerRole: GraphReviewerRole | undefined;
  }): Promise<KnowledgeGraph | undefined>;
}

/** Repositories bound to one transaction, so a graph is never half created. */
export interface GraphScope {
  graphs: GraphRepository;
  ontologies: OntologyRepository;
  entities: EntityRepository;
  relations: RelationRepository;
  binding: EovBindingRepository;
}

export interface GraphTransactions {
  run<T>(fn: (scope: GraphScope) => Promise<T>): Promise<T>;
}

export interface GraphTemplate {
  tags: Array<{
    name: string;
    description?: string;
    properties?: OntologyPropertyInput[];
  }>;
  edges: Array<{ name: string; source?: string | undefined; target?: string | undefined }>;
}
