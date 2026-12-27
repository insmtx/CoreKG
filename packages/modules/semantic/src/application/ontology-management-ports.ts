import type { Id } from "@corekg/shared";
import type { OntologyLayer, OntologyPropertyType } from "../domain/ontology.js";
import type { ResolvedOntologyView } from "../domain/ontology-resolution.js";
import type { OntologyRule, RuleSeverity } from "../domain/ontology-rules.js";
import type { UpgradeAffected, UpgradeBlocker } from "./graph-binding-ports.js";

/** Ontology management (task 2.1, design §6.1). Family-versioned customer rows;
 * platform/industry are global read-only. Internal records use camelCase; the
 * interfaces layer serializes to snake_case DTOs. Child rows use numeric ids. */

export type ManagedStatus = "draft" | "active" | "published" | "archived";

export interface ManagedFamily {
  id: Id;
  publicId: string;
  layer: OntologyLayer;
  orgId: Id | null;
  name: string;
  description: string;
  parentFamilyId: Id | null;
}

export interface ManagedVersion {
  id: Id;
  publicId: string;
  layer: OntologyLayer;
  orgId: Id | null;
  name: string;
  description: string;
  version: number;
  status: ManagedStatus;
  publishedAt: Date | null;
  familyId: Id;
  parentFamilyId: Id | null;
}

export interface ManagedProperty {
  id: Id;
  key: string;
  name: string;
  type: OntologyPropertyType;
  required: boolean;
  enumValues: unknown[] | null;
  isIdentifier: boolean;
}

export interface ManagedClass {
  id: Id;
  key: string;
  name: string;
  description: string;
  parentId: Id | null;
  parentKey: string | null;
  deprecated: boolean;
  properties: ManagedProperty[];
}

export interface ManagedRelation {
  id: Id;
  key: string;
  name: string;
  subjectClassKey: string | null;
  objectClassKey: string | null;
  matchWeight: number;
  excludesMatching: boolean;
}

export interface ManagedRule {
  id: Id;
  severity: RuleSeverity;
  rule: OntologyRule;
}

export interface ManagedSummary {
  publicId: string;
  layer: OntologyLayer;
  name: string;
  version: number;
  status: ManagedStatus;
  familyPublicId: string;
  parentFamilyPublicId: string | null;
  classCount: number;
  relationCount: number;
}

export interface ManagedVersionChainEntry {
  publicId: string;
  version: number;
  status: ManagedStatus;
}

export interface PropertyInput {
  name: string;
  key?: string;
  type: OntologyPropertyType;
  required: boolean;
  enumValues?: unknown[] | null;
  isIdentifier?: boolean;
}

export interface ClassCreateInput {
  name: string;
  description?: string;
  parentKey?: string | null;
  deprecated?: boolean;
  properties?: PropertyInput[];
}

export interface ClassUpdateInput {
  name?: string;
  description?: string;
  deprecated?: boolean;
  properties?: PropertyInput[];
}

export interface RelationCreateInput {
  name: string;
  subjectClassKey?: string | null;
  objectClassKey?: string | null;
  matchWeight?: number;
  excludesMatching?: boolean;
}

export interface RelationUpdateInput {
  name?: string;
  matchWeight?: number;
  excludesMatching?: boolean;
}

export interface PublishImpact {
  blocked: boolean;
  blockers: UpgradeBlocker[];
  affected: UpgradeAffected;
}

/**
 * Persistence for family-versioned ontology management. Write methods run inside
 * the caller's transaction; the repository is constructed on that handle. Legacy
 * graph-local ontology rows are never touched here.
 */
export interface OntologyManagementRepository {
  /** Visible version by public id: platform/industry global, own-org customer. */
  findVersion(orgId: Id, publicId: string): Promise<ManagedVersion | undefined>;
  findFamily(orgId: Id, publicId: string): Promise<ManagedFamily | undefined>;
  familyById(familyId: Id): Promise<ManagedFamily | undefined>;
  listVersions(orgId: Id, filters: {
    layer?: OntologyLayer;
    parentFamilyPublicId?: string;
    includeArchived: boolean;
  }): Promise<ManagedSummary[]>;
  versionChain(familyId: Id): Promise<ManagedVersionChainEntry[]>;

  createFamilyDraft(input: {
    orgId: Id;
    name: string;
    description: string;
    parentFamilyId: Id | null;
    actorId: Id;
  }): Promise<ManagedVersion>;
  /** Idempotent: returns the existing draft, else clones the published version. */
  cloneDraft(version: ManagedVersion, actorId: Id): Promise<ManagedVersion>;
  patchDraft(versionId: Id, patch: {
    name?: string;
    description?: string;
    parentFamilyId?: Id | null;
  }): Promise<ManagedVersion>;
  /** Promote draft + archive prior published + sync family name/description;
   * returns the actual published row (DB `published_at`, never a client clock). */
  publishDraft(version: ManagedVersion): Promise<ManagedVersion>;
  deleteDraft(version: ManagedVersion): Promise<void>;

  listClasses(versionId: Id): Promise<ManagedClass[]>;
  listRelations(versionId: Id): Promise<ManagedRelation[]>;
  listRules(versionId: Id): Promise<ManagedRule[]>;
  /** Owning version + logical key of a child row (any version), for inherited checks. */
  classRow(classId: Id): Promise<{ ontologyId: Id; key: string } | undefined>;
  relationRow(relationId: Id): Promise<{ ontologyId: Id; key: string } | undefined>;
  ruleRow(ruleId: Id): Promise<{ ontologyId: Id; severity: RuleSeverity; rule: OntologyRule } | undefined>;
  /** Effective row ids per logical key across the chain; local overrides win. */
  childRowIds(versionId: Id): Promise<{
    classes: Map<string, Id>;
    relations: Map<string, Id>;
    /** Keyed `${classKey}.${propertyKey}`. */
    properties: Map<string, Id>;
  }>;
  /** Public ids for source provenance serialization. */
  versionLabels(ids: Id[]): Promise<Map<Id, { ontologyPublicId: string; familyPublicId: string | null }>>;
  /** Merged effective view: published ancestor chain + this version last. */
  effectiveView(versionId: Id): Promise<ResolvedOntologyView>;

  createClass(versionId: Id, input: ClassCreateInput): Promise<ManagedClass>;
  updateClass(versionId: Id, classId: Id, input: ClassUpdateInput): Promise<ManagedClass>;
  deleteClass(versionId: Id, classId: Id): Promise<void>;
  createRelation(versionId: Id, input: RelationCreateInput): Promise<ManagedRelation>;
  updateRelation(versionId: Id, relationId: Id, input: RelationUpdateInput): Promise<ManagedRelation>;
  deleteRelation(versionId: Id, relationId: Id): Promise<void>;
  createRule(versionId: Id, severity: RuleSeverity, rule: OntologyRule): Promise<ManagedRule>;
  updateRule(versionId: Id, ruleId: Id, patch: { severity?: RuleSeverity; rule?: OntologyRule }): Promise<ManagedRule>;
  deleteRule(versionId: Id, ruleId: Id): Promise<void>;

  /** Impact of publishing this draft over every graph whose chain includes its family. */
  publishImpact(version: ManagedVersion): Promise<PublishImpact>;
}

/** Transaction scope: management writes commit (or roll back) as one use case. */
export interface OntologyManagementTransactions {
  run<T>(fn: (repo: OntologyManagementRepository) => Promise<T>): Promise<T>;
}