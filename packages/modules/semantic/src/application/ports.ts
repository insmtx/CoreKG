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
import type { RevisionChangeKind } from "../domain/revisions.js";
import type { ResolvedOntologyView } from "../domain/ontology-resolution.js";
import type { GraphObjectSnapshotReader } from "./graph-object-snapshot.js";
import type { PublishRecordInput } from "./knowledge-transactions.js";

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
  code:
    | "unknown_class"
    | "unknown_relation_type"
    | "unknown_property"
    | "type_mismatch"
    | "missing_required"
    | "class_mismatch"
    | "invalid_predicate"
    | "ontology_rule_violation";
  field: string;
  /** Present for `ontology_rule_violation` errors (task 2.1 rule DSL). */
  ruleId?: Id;
  ruleKind?: string;
  message?: string;
  objectType?: "entity" | "relation" | "fact" | "event";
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
    /** Updated row id, excluded from DB-backed rule reads (unused for entities). */
    entityId?: Id;
  }): Promise<ValidationResult>;
  validateRelation(input: {
    namespaceId: Id;
    relationKey: string;
    subjectClassKey: string | null;
    objectClassKey: string | null;
    subjectId?: Id;
    objectId?: Id;
    validFrom?: Date;
    validTo?: Date | null;
    excludeRelationId?: Id;
  }): Promise<ValidationResult>;
  validateFact(input: {
    namespaceId: Id;
    subjectClassKey: string;
    predicate: string;
    value: FactValue;
    subjectId?: Id;
    validFrom?: Date;
    validTo?: Date | null;
    excludeFactId?: Id;
  }): Promise<ValidationResult>;
  /** Predicate -> declaring property row; undefined when unresolvable (§6.3). */
  resolveFactProperty(
    namespaceId: Id,
    subjectClassKey: string,
    predicate: string,
  ): Promise<FactPropertyRef | undefined>;
  /** Current bound EOV of the namespace's graph; 404 when unbound. */
  boundEovId(namespaceId: Id): Promise<Id>;
  /** Bound resolved view, or undefined when the graph has no binding yet. */
  effectiveView(namespaceId: Id): Promise<ResolvedOntologyView | undefined>;
}

/** Reverse publication mapping item (contracts sourceCandidateSchema). */
export interface SourceCandidateItem {
  candidatePublicId: string;
  runPublicId: string;
  targetType: "entity" | "relation" | "fact" | "event";
  targetPublicId: string;
  linkKind: "created" | "merged_into" | "split_into" | "updated";
  publishRecordPublicId: string | null;
  createdAt: Date;
}

/**
 * Implemented by extraction (`createSourceCandidateReader`); semantic embeds
 * the reverse mapping in fact/event detail. Absent injection yields [].
 */
export interface SourceCandidateReader {
  listSourceCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: "entity" | "relation" | "fact" | "event";
    targetPublicId: string;
  }): Promise<SourceCandidateItem[]>;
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

  /**
   * Live-relation facts for `relation_cardinality` rules (task 2.1): edges
   * sharing the subject (relation key + optional endpoint class scopes),
   * excluding the row being updated, plus whether a duplicate triple exists.
   * Endpoint scopes are descendant-inclusive key sets resolved by the caller
   * from the bound view (`descendantClassKeys`), so SQL matches the same
   * ancestry semantics as impact.
   */
  relationCardinalityFacts(input: {
    namespaceId: Id;
    relationKey: string;
    subjectId: Id;
    objectId: Id;
    subjectClassKeys?: readonly string[];
    objectClassKeys?: readonly string[];
    excludeRelationId?: Id;
  }): Promise<{ subjectEdgeCount: number; duplicateExists: boolean }>;
  /** Whether a live fact overlaps the half-open interval for the same subject/predicate. */
  factOverlapExists(input: {
    namespaceId: Id;
    subjectId: Id;
    predicate: string;
    validFrom: Date;
    validTo: Date | null;
    excludeFactId?: Id;
  }): Promise<boolean>;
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
    /** Undefined preserves the current row's visibility. */
    visibility?: Visibility;
  }): Promise<Entity | undefined>;
  /** Status transition with version bump (bulk deprecate). */
  setStatus(input: KnowledgeStatusInput): Promise<Entity | undefined>;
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
  /** Row-locked lookup for delete; undefined when absent or foreign-org. */
  lockByPublicId(orgId: Id, publicId: string): Promise<Entity | undefined>;
  /** FK-reference summary blocking hard delete (Task 2.5). */
  countReferences(id: Id): Promise<{
    relations: number;
    facts: number;
    events: number;
    mergedInto: number;
    resolutionCandidates: number;
    merges: number;
    splits: number;
  }>;
  /** Hard-deletes aliases + the row; evidence links cleaned by the caller. */
  delete(id: Id): Promise<boolean>;
}

/**
 * Transaction scope for entity writes: alias changes and their outbox events
 * commit (or roll back) together. Repositories never open transactions.
 */
export interface EntityWriteScope {
  entities: EntityRepository;
  publish(event: EventEnvelope): Promise<boolean>;
  publishRecord(input: PublishRecordInput): Promise<void>;
  snapshots: GraphObjectSnapshotReader;
  deleteEvidenceLinks(targetType: "entity" | "relation" | "fact" | "event", targetId: Id): Promise<void>;
}

export interface EntityTransactions {
  run<T>(fn: (scope: EntityWriteScope) => Promise<T>): Promise<T>;
}

/** Relation writes and their outbox events share one transaction (§6.6/§6.7). */
export interface RelationWriteScope {
  relations: RelationRepository;
  publish(event: EventEnvelope): Promise<boolean>;
  publishRecord(input: PublishRecordInput): Promise<void>;
  snapshots: GraphObjectSnapshotReader;
  deleteEvidenceLinks(targetType: "entity" | "relation" | "fact" | "event", targetId: Id): Promise<void>;
}

export interface RelationTransactions {
  run<T>(fn: (scope: RelationWriteScope) => Promise<T>): Promise<T>;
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
  findById(id: Id): Promise<Relation | undefined>;
  findByPublicId(orgId: Id, publicId: string, read?: ReadScope): Promise<Relation | undefined>;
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
    /** Undefined preserves the current row's visibility. */
    visibility?: Visibility;
  }): Promise<Relation | undefined>;
  /** Status transition with version bump (bulk deprecate). */
  setStatus(input: KnowledgeStatusInput): Promise<Relation | undefined>;
  /**
   * Live published relations touching one entity, unfiltered write-side lookup
   * for the class-change compatibility precheck (no ACL: write path).
   */
  listTouching(input: { namespaceId: Id; entityId: Id }): Promise<Relation[]>;
  list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    asOf: Date | undefined;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<Page<Relation>>;
  /** Row-locked lookup for delete; undefined when absent or foreign-org. */
  lockByPublicId(orgId: Id, publicId: string): Promise<Relation | undefined>;
  /** Hard-deletes the row; evidence links cleaned by the caller. */
  delete(id: Id): Promise<boolean>;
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

/**
 * One revision joined with its parent fact's identity. `status` is the
 * parent's current status, except under recorded_as_of where it is the
 * historical status derived from the revision's change_kind — but only for
 * parents that reached a formal status (published/deprecated/conflicted);
 * never-published drafts report the parent's draft status at every cognition
 * and stay out of collection reads. Visibility, confidence and ACL always
 * come from the current parent row. Internal ids stay inside the application
 * layer; serializers expose public ids only. `actorPublicId` is null when the
 * editor row is gone.
 */
export interface FactRevisionView {
  factId: Id;
  factPublicId: string;
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  subjectPublicId: string;
  predicate: string;
  effectiveOntologyVersionId: Id | null;
  propertyKey: string | null;
  propertyId: Id | null;
  value: FactValue;
  validFrom: Date;
  validTo: Date | null;
  visibility: Visibility;
  status: KnowledgeStatus;
  confidence: number | null;
  version: number;
  changeKind: RevisionChangeKind;
  actorPublicId: string | null;
  reason: string;
  recordedAt: Date;
  supersededAt: Date | null;
}

export interface FactUpdateInput {
  id: Id;
  value: FactValue;
  objectValue: string;
  effectiveOntologyVersionId: Id;
  propertyKey: string;
  propertyId: Id;
  validFrom: Date;
  validTo: Date | null;
  visibility: Visibility;
  confidence: number | null;
  recordedAt: Date;
  updatedBy: Id;
}

export interface KnowledgeStatusInput {
  id: Id;
  status: KnowledgeStatus;
  recordedAt: Date;
  updatedBy: Id;
}

export interface FactRevisionQuery {
  orgId: Id;
  namespaceId: Id;
  factId: Id | undefined;
  subjectId: Id | undefined;
  predicate: string | undefined;
  asOf: Date | undefined;
  recordedAsOf: Date | undefined;
  /** true: every revision; false: only the cognition current at the query time. */
  history: boolean;
  includeDeprecated: boolean;
  cursor: string | undefined;
  limit: number;
}

export interface FactRepository {
  insert(input: NewFact): Promise<Fact>;
  findById(id: Id): Promise<Fact | undefined>;
  findByPublicId(orgId: Id, publicId: string, read?: ReadScope): Promise<Fact | undefined>;
  /** FOR UPDATE row lock serializing PATCH/deprecate/conflict writes. */
  lockByPublicId(orgId: Id, publicId: string): Promise<Fact | undefined>;
  /** Applies the new current state and bumps version by one. */
  update(input: FactUpdateInput): Promise<Fact | undefined>;
  /** Status transition with version bump (deprecate / conflict mark). */
  setStatus(input: KnowledgeStatusInput): Promise<Fact | undefined>;
  list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    predicate: string | undefined;
    asOf: Date | undefined;
    includeDeprecated: boolean;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<Page<Fact>>;
  listConflicts(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    limit: number;
  } & ReadAcl): Promise<FactConflict[]>;
  /**
   * Live published facts for one subject, unfiltered write-side lookup for the
   * class-change compatibility precheck (no ACL: write path).
   */
  listBySubject(input: { namespaceId: Id; subjectId: Id }): Promise<Fact[]>;
  /** A published fact with the same subject/predicate, overlapping validity and a different value. */
  findOverlapConflict(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id;
    predicate: string;
    validFrom: Date;
    validTo: Date | null;
    objectType: string;
    objectValue: string;
    excludeId: Id;
  }): Promise<Fact | undefined>;
  listRevisions(input: FactRevisionQuery & ReadAcl): Promise<Page<FactRevisionView>>;
  /** Hard-deletes revisions + values + the row; evidence links cleaned by caller. */
  delete(id: Id): Promise<boolean>;
}

export interface NewEvent {
  orgId: Id;
  namespaceId: Id;
  eventType: string;
  subjectId: Id;
  /** Bound EOV resolved at write time (§6.3). */
  effectiveOntologyVersionId: Id;
  occurredAt: Date;
  recordedAt: Date;
  properties: Record<string, unknown>;
  visibility: Visibility;
  confidence: number | null;
  createdBy: Id;
  status: KnowledgeStatus;
}

export interface EventUpdateInput {
  id: Id;
  eventType: string;
  effectiveOntologyVersionId: Id;
  occurredAt: Date;
  properties: Record<string, unknown>;
  visibility: Visibility;
  confidence: number | null;
  recordedAt: Date;
  updatedBy: Id;
}

/**
 * One event revision joined with parent identity; public ids only at the edge.
 * Status semantics mirror FactRevisionView: recorded_as_of derives historical
 * status only for parents that reached a formal status.
 */
export interface EventRevisionView {
  eventId: Id;
  eventPublicId: string;
  orgId: Id;
  namespaceId: Id;
  eventType: string;
  subjectId: Id;
  subjectPublicId: string;
  effectiveOntologyVersionId: Id | null;
  occurredAt: Date;
  properties: Record<string, unknown>;
  visibility: Visibility;
  status: KnowledgeStatus;
  confidence: number | null;
  version: number;
  changeKind: RevisionChangeKind;
  actorPublicId: string | null;
  reason: string;
  recordedAt: Date;
  supersededAt: Date | null;
}

export interface EventRevisionQuery {
  orgId: Id;
  namespaceId: Id;
  eventId: Id | undefined;
  subjectId: Id | undefined;
  asOf: Date | undefined;
  recordedAsOf: Date | undefined;
  history: boolean;
  includeDeprecated: boolean;
  cursor: string | undefined;
  limit: number;
}

export interface EventRepository {
  insert(input: NewEvent): Promise<KnowledgeEvent>;
  findById(id: Id): Promise<KnowledgeEvent | undefined>;
  findByPublicId(orgId: Id, publicId: string, read?: ReadScope): Promise<KnowledgeEvent | undefined>;
  lockByPublicId(orgId: Id, publicId: string): Promise<KnowledgeEvent | undefined>;
  update(input: EventUpdateInput): Promise<KnowledgeEvent | undefined>;
  setStatus(input: KnowledgeStatusInput): Promise<KnowledgeEvent | undefined>;
  list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    asOf: Date | undefined;
    from: Date | undefined;
    to: Date | undefined;
    includeDeprecated: boolean;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<Page<KnowledgeEvent>>;
  listRevisions(input: EventRevisionQuery & ReadAcl): Promise<Page<EventRevisionView>>;
  /** Hard-deletes revisions + the row; evidence links cleaned by the caller. */
  delete(id: Id): Promise<boolean>;
}
