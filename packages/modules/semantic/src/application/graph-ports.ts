import type { Id } from "@corekg/shared";
import type { KnowledgeGraph, GraphStatus } from "../domain/graph.js";
import type { OntologyRepository, OntologyPropertyInput, Page } from "./ports.js";

export interface NewGraph {
  orgId: Id;
  spaceId: Id;
  ontologyId: Id;
  name: string;
  description: string;
  createdBy: Id;
}

export interface GraphRepository {
  insert(input: NewGraph): Promise<KnowledgeGraph>;
  findByPublicId(orgId: Id, publicId: string): Promise<KnowledgeGraph | undefined>;
  findByOrgName(orgId: Id, name: string): Promise<KnowledgeGraph | undefined>;
  list(input: {
    orgId: Id;
    spaceIds: Id[];
    workspacePublicId: string | undefined;
    cursor: string | undefined;
    limit: number;
  }): Promise<Page<KnowledgeGraph>>;
  update(input: {
    orgId: Id;
    publicId: string;
    name: string | undefined;
    description: string | undefined;
    status: GraphStatus | undefined;
  }): Promise<KnowledgeGraph | undefined>;
}

/** Structurally satisfied by tenancy's `SpaceWriter`; takes the caller's db handle. */
export interface GraphSpaceWriter {
  create(input: {
    orgId: Id;
    workspacePublicId: string;
    name: string;
    type: "graph";
    description?: string;
    createdBy?: Id;
  }): Promise<{ id: Id; publicId: string }>;
  archive(input: { orgId: Id; spaceId: Id }): Promise<void>;
}

/** Repositories bound to one transaction, so a graph is never half created. */
export interface GraphScope {
  graphs: GraphRepository;
  spaces: GraphSpaceWriter;
  ontologies: OntologyRepository;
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
