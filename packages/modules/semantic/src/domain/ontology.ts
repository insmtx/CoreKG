import type { Id } from "@corekg/shared";

export type OntologyLayer = "platform" | "industry" | "customer";
export type OntologyPropertyType = "string" | "number" | "time" | "bool";

/**
 * Version lifecycle: draft -> published -> archived. `active` is the legacy
 * graph-local status (mutable in place); published/archived content is
 * immutable (database-enforced).
 */
export type OntologyVersionStatus = "draft" | "active" | "published" | "archived";

/** Stable identity across versions; one published version per family. */
export interface OntologyFamily {
  id: Id;
  publicId: string;
  layer: OntologyLayer;
  orgId: Id | null;
  name: string;
  description: string;
  createdBy: Id | null;
  createdAt: Date;
}

/** Platform/industry ontologies have no org; customer ontologies belong to one. */
export interface Ontology {
  id: Id;
  publicId: string;
  layer: OntologyLayer;
  orgId: Id | null;
  name: string;
  version: number;
  status: OntologyVersionStatus;
  /** Null only for legacy rows created before stage 0. */
  ontologyFamilyId?: Id | null;
  /** References a family, never a version row. */
  parentFamilyId?: Id | null;
  description?: string;
  publishedAt?: Date | null;
  createdBy?: Id | null;
}

export interface OntologyClass {
  id: Id;
  ontologyId: Id;
  parentId: Id | null;
  name: string;
  description: string;
  /** Stable logical key; null marks legacy rows, immutable once set. */
  classKey?: string | null;
}

export interface OntologyProperty {
  id: Id;
  classId: Id;
  name: string;
  type: OntologyPropertyType;
  required: boolean;
  enumValues: unknown[] | null;
  /** Stable logical key; null marks legacy rows, immutable once set. */
  propertyKey?: string | null;
  /** Identifier properties drive strong resolution matches. */
  isIdentifier?: boolean;
}

/** A null subject/object class means the relation accepts any class. */
export interface OntologyRelation {
  id: Id;
  ontologyId: Id;
  name: string;
  subjectClassId: Id | null;
  objectClassId: Id | null;
  /** Stable logical key; null marks legacy rows, immutable once set. */
  relationKey?: string | null;
  /** Neighbor-match weight (resolution layer 5). */
  matchWeight?: number;
  /** Relation types excluded from (negative evidence in) matching. */
  excludesMatching?: boolean;
}
