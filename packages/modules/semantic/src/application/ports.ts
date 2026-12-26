import type { AuthenticatedCaller, Id } from "@corekg/shared";
import type { ReadFilter } from "@corekg/permission";
import type { EventEnvelope } from "@corekg/contracts";
import type { AliasSource, Entity, EntityAlias } from "../domain/entity.js";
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

/** A class resolved through the namespace's currently bound EOV (§6.1). */
export interface ClassRef {
  /** Class row id inside the EOV member version that supplies the class. */
  classId: Id;
  classKey: string;
  eovId: Id;
}

/** A relation type resolved through the namespace's currently bound EOV. */
export interface RelationTypeRef {
  relationTypeId: Id;
  relationKey: string;
  eovId: Id;
  subjectClassKey: string | null;
  objectClassKey: string | null;
}

/** A fact predicate resolved to its declaring property row in the bound EOV. */
export interface FactPropertyRef {
  propertyId: Id;
  propertyKey: string;
  eovId: Id;
}

/**
 * Ontology lookups and validation against the graph's current EOV binding,
 * implemented by `OntologyService`. Display names resolve to logical keys;
 * internal row ids are accepted only to re-resolve through the same EOV.
 */
export interface OntologyPort {
  resolveClass(namespaceId: Id, ref: { name?: string; classId?: Id }): Promise<ClassRef | undefined>;
  resolveRelationType(
    namespaceId: Id,
    ref: { name?: string; relationTypeId?: Id },
  ): Promise<RelationTypeRef | undefined>;
  validateEntity(input: {
    namespaceId: Id;
    classKey: string;
    properties: Record<string, unknown>;
  }): Promise<ValidationResult>;
  validateRelation(input: {
    namespaceId: Id;
    relationKey: string;
    subjectClassKey: string | null;
    objectClassKey: string | null;
  }): Promise<ValidationResult>;
  validateFact(input: {
    namespaceId: Id;
    subjectClassKey: string;
    predicate: string;
    value: FactValue;
  }): Promise<ValidationResult>;
  /** Predicate -> declaring property row; undefined when unresolvable (§6.3). */
  resolveFactProperty(
    namespaceId: Id,
    subjectClassKey: string,
    predicate: string,
  ): Promise<FactPropertyRef | undefined>;
  /** Current bound EOV of the namespace's graph; 404 when unbound. */
  boundEovId(namespaceId: Id): Promise<Id>;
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
  /** Logical key of one class row (legacy rows fall back to lower(name)). */
  classKeyById(classId: Id): Promise<string | undefined>;
  relationKeyById(relationId: Id): Promise<string | undefined>;
  /** Row id of a logical key inside one immutable ontology version. */
  classIdByKey(ontologyVersionId: Id, classKey: string): Promise<Id | undefined>;
  relationIdByKey(ontologyVersionId: Id, relationKey: string): Promise<Id | undefined>;
  propertyIdByKey(ontologyVersionId: Id, classKey: string, propertyKey: string): Promise<Id | undefined>;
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
  classKey: string;
  effectiveOntologyVersionId: Id;
  canonicalName: string;
  normalizedName: string;
  properties: Record<string, unknown>;
  visibility: Visibility;
  confidence: number | null;
  createdBy: Id;
  status: KnowledgeStatus;
}

export interface NewAlias {
  orgId: Id;
  namespaceId: Id;
  entityId: Id;
  alias: string;
  normalizedAlias: string;
  source: AliasSource;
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
    classId: Id;
    classKey: string;
    effectiveOntologyVersionId: Id;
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
  listAliases(entityId: Id): Promise<EntityAlias[]>;
  findAliasByPublicId(orgId: Id, publicId: string): Promise<EntityAlias | undefined>;
  findAliasByNormalized(namespaceId: Id, normalizedAlias: string): Promise<EntityAlias | undefined>;
  /** Undefined when the namespace-unique normalized alias is already taken. */
  insertAlias(input: NewAlias): Promise<EntityAlias | undefined>;
  deleteAlias(id: Id): Promise<boolean>;
}

/**
 * Transaction scope for entity writes: alias changes and their outbox events
 * commit (or roll back) together. Repositories never open transactions.
 */
export interface EntityWriteScope {
  entities: EntityRepository;
  publish(event: EventEnvelope): Promise<boolean>;
}

export interface EntityTransactions {
  run<T>(fn: (scope: EntityWriteScope) => Promise<T>): Promise<T>;
}

export interface NewRelation {
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  relationTypeId: Id;
  relationKey: string;
  effectiveOntologyVersionId: Id;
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
    relationKey: string;
    effectiveOntologyVersionId: Id;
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
  /** Bound EOV and declaring property resolved at write time (§6.3). */
  effectiveOntologyVersionId: Id;
  propertyKey: string;
  propertyId: Id;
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
  /** Bound EOV resolved at write time (§6.3). */
  effectiveOntologyVersionId: Id;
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
