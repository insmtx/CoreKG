import type { AuthenticatedCaller, Id } from "@corekg/shared";
import type { ReadFilter } from "@corekg/permission";
import type { Entity } from "../domain/entity.js";
import type { Relation } from "../domain/relation.js";
import type { Fact, FactValue } from "../domain/fact.js";
import type { KnowledgeEvent } from "../domain/event.js";
import type {
  Ontology,
  OntologyClass,
  OntologyProperty,
  OntologyPropertyType,
  OntologyRelation,
} from "../domain/ontology.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/**
 * Server-injected read ACL for list/detail queries: the verified `ReadFilter`
 * and caller from an `AuthorizedGraphReadContext`. Never supplied by HTTP input.
 */
export interface ReadAcl {
  readFilter: ReadFilter;
  caller: AuthenticatedCaller;
}

/** Optional read-scoping for single-object lookups used by read routes. */
export interface ReadScope extends ReadAcl {
  namespaceId: Id;
}

export interface ValidationError {
  code: "unknown_class" | "unknown_property" | "type_mismatch" | "missing_required" | "class_mismatch";
  field: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationError[];
}

/** Ontology lookups and validation, implemented by `OntologyService` in Task 7. */
export interface OntologyPort {
  resolveClass(orgId: Id, name: string): Promise<Id | undefined>;
  resolveRelationType(orgId: Id, name: string): Promise<Id | undefined>;
  validateEntity(input: {
    orgId: Id;
    classId: Id;
    properties: Record<string, unknown>;
  }): Promise<ValidationResult>;
  validateRelation(input: {
    orgId: Id;
    relationTypeId: Id;
    subjectClassId: Id;
    objectClassId: Id;
  }): Promise<ValidationResult>;
  validateFact(input: {
    orgId: Id;
    subjectClassId: Id;
    predicate: string;
    value: FactValue;
  }): Promise<ValidationResult>;
}

export interface OntologyClassRecord {
  id: Id;
  ontologyId: Id;
  parentId: Id | null;
  name: string;
  layer: "platform" | "industry" | "customer";
  version: number;
  /** Stable logical key; null/absent marks legacy rows. */
  classKey?: string | null;
}

export interface OntologyRelationRecord {
  id: Id;
  ontologyId: Id;
  name: string;
  subjectClassId: Id | null;
  objectClassId: Id | null;
  layer: "platform" | "industry" | "customer";
  version: number;
  relationKey?: string | null;
}

export interface OntologyPropertyRecord {
  classId: Id;
  name: string;
  type: OntologyPropertyType;
  required: boolean;
  propertyKey?: string | null;
}

export interface OntologyPropertyInput {
  name: string;
  type: OntologyPropertyType;
  required: boolean;
}

export interface OntologySummary {
  publicId: string;
  layer: "platform" | "industry" | "customer";
  name: string;
  version: number;
  classCount: number;
  relationCount: number;
}

/** Reads the ontologies visible to one org. Writes stay in the curation flow. */
export interface OntologyRepository {
  findClass(orgId: Id, name: string): Promise<OntologyClassRecord | undefined>;
  findClassById(orgId: Id, classId: Id): Promise<OntologyClassRecord | undefined>;
  findRelationType(orgId: Id, name: string): Promise<OntologyRelationRecord | undefined>;
  findRelationTypeById(orgId: Id, id: Id): Promise<OntologyRelationRecord | undefined>;
  /** Self followed by every ancestor, nearest first. Empty when the id is invisible. */
  classAncestry(classId: Id): Promise<Id[]>;
  propertiesForClasses(classIds: Id[]): Promise<OntologyPropertyRecord[]>;
  list(orgId: Id, layer: "platform" | "industry" | "customer" | undefined): Promise<OntologySummary[]>;

  /** Customer ontologies are created with their graph and never leave its org. */
  insertCustomerOntology(input: { orgId: Id; name: string }): Promise<Ontology>;
  findOntologyById(id: Id): Promise<Ontology | undefined>;
  bumpVersion(ontologyId: Id): Promise<number>;
  listClasses(ontologyId: Id): Promise<OntologyClass[]>;
  listProperties(ontologyId: Id): Promise<OntologyProperty[]>;
  createClass(input: {
    ontologyId: Id;
    name: string;
    description: string;
    properties: OntologyPropertyInput[];
  }): Promise<OntologyClass>;
  updateClass(input: {
    ontologyId: Id;
    classId: Id;
    name: string | undefined;
    description: string | undefined;
    properties: OntologyPropertyInput[] | undefined;
  }): Promise<OntologyClass | undefined>;
  deleteClass(ontologyId: Id, classId: Id): Promise<boolean>;
  classInUse(classId: Id): Promise<boolean>;
  listRelations(ontologyId: Id): Promise<OntologyRelation[]>;
  createRelation(input: {
    ontologyId: Id;
    name: string;
    subjectClassId: Id | null;
    objectClassId: Id | null;
  }): Promise<OntologyRelation>;
  updateRelation(input: {
    ontologyId: Id;
    relationId: Id;
    subjectClassId: Id | null;
    objectClassId: Id | null;
  }): Promise<OntologyRelation | undefined>;
  deleteRelation(ontologyId: Id, relationId: Id): Promise<boolean>;
  relationInUse(relationId: Id): Promise<boolean>;
}

export interface NewEntity {
  orgId: Id;
  namespaceId: Id;
  classId: Id;
  canonicalName: string;
  normalizedName: string;
  properties: Record<string, unknown>;
  visibility: Visibility;
  confidence: number | null;
  createdBy: Id;
  status: KnowledgeStatus;
}

export interface EntityRepository {
  findByNaturalKey(key: {
    namespaceId: Id;
    classId: Id;
    normalizedName: string;
  }): Promise<Entity | undefined>;
  findById(id: Id): Promise<Entity | undefined>;
  findByPublicId(orgId: Id, publicId: string, read?: ReadScope): Promise<Entity | undefined>;
  insert(input: NewEntity): Promise<Entity>;
  update(input: {
    id: Id;
    canonicalName: string;
    normalizedName: string;
    properties: Record<string, unknown>;
  }): Promise<Entity | undefined>;
  list(input: {
    orgId: Id;
    namespaceId: Id;
    q: string | undefined;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<Page<Entity>>;
}

export interface NewRelation {
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  relationTypeId: Id;
  objectId: Id;
  properties: Record<string, unknown>;
  validFrom: Date;
  validTo: Date | null;
  visibility: Visibility;
  confidence: number | null;
  createdBy: Id;
  status: KnowledgeStatus;
}

export interface RelationRepository {
  insert(input: NewRelation): Promise<Relation>;
  findByPublicId(orgId: Id, publicId: string): Promise<Relation | undefined>;
  /** Any lifecycle status counts, so duplicates cannot be re-imported as drafts. */
  existsTriple(input: {
    namespaceId: Id;
    relationTypeId: Id;
    subjectId: Id;
    objectId: Id;
  }): Promise<boolean>;
  update(input: {
    id: Id;
    relationTypeId: Id;
    properties: Record<string, unknown>;
    validFrom: Date;
    validTo: Date | null;
  }): Promise<Relation | undefined>;
  list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    asOf: Date | undefined;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<Page<Relation>>;
}

export interface NewFact {
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  predicate: string;
  value: FactValue;
  objectValue: string;
  validFrom: Date;
  validTo: Date | null;
  recordedAt: Date;
  visibility: Visibility;
  confidence: number | null;
  createdBy: Id;
  status: KnowledgeStatus;
}

export interface FactConflict {
  existing: Fact;
  conflicting: Fact;
  overlapFrom: Date;
  overlapTo: Date | null;
}

export interface FactRepository {
  insert(input: NewFact): Promise<Fact>;
  list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    predicate: string | undefined;
    asOf: Date | undefined;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<Page<Fact>>;
  listConflicts(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    limit: number;
  } & ReadAcl): Promise<FactConflict[]>;
}

export interface NewEvent {
  orgId: Id;
  namespaceId: Id;
  eventType: string;
  subjectId: Id;
  occurredAt: Date;
  properties: Record<string, unknown>;
  visibility: Visibility;
  confidence: number | null;
  createdBy: Id;
  status: KnowledgeStatus;
}

export interface EventRepository {
  insert(input: NewEvent): Promise<KnowledgeEvent>;
  list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    from: Date | undefined;
    to: Date | undefined;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<Page<KnowledgeEvent>>;
}
