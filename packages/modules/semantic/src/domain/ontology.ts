import type { Id } from "@corekg/shared";

export type OntologyLayer = "platform" | "industry" | "customer";
export type OntologyPropertyType = "string" | "number" | "time" | "bool";

/** Platform/industry ontologies have no org; customer ontologies belong to one. */
export interface Ontology {
  id: Id;
  publicId: string;
  layer: OntologyLayer;
  orgId: Id | null;
  name: string;
  version: number;
  status: string;
}

export interface OntologyClass {
  id: Id;
  ontologyId: Id;
  parentId: Id | null;
  name: string;
  description: string;
}

export interface OntologyProperty {
  id: Id;
  classId: Id;
  name: string;
  type: OntologyPropertyType;
  required: boolean;
  enumValues: unknown[] | null;
}

/** A null subject/object class means the relation accepts any class. */
export interface OntologyRelation {
  id: Id;
  ontologyId: Id;
  name: string;
  subjectClassId: Id | null;
  objectClassId: Id | null;
}
