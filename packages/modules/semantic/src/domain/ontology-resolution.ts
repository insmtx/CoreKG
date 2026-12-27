import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { OntologyLayer, OntologyPropertyType } from "./ontology.js";
import type { OntologyLayerRule, OntologyRule, ResolvedRule } from "./ontology-rules.js";

/**
 * Effective-ontology resolution by logical key (stage 0 task 0.2).
 *
 * Items are matched across ontology layers by their stable logical key, never
 * by display name: a rename only changes `name`, and two items sharing a name
 * but holding different keys stay distinct. Layers are merged root -> leaf
 * (platform -> industry -> customer) along the `parent_family_id` chain. A child
 * layer may add items and tighten inherited ones (required false -> true, enum
 * superset -> subset) but may not change a type, relax required/enum, or delete
 * an inherited item; any such conflict raises `ontology_conflict` (422).
 */

/** Provenance of one resolved item: the layer/family/version that supplied it. */
export interface OntologyItemSource {
  layer: OntologyLayer;
  /** Null for the graph-local layer, which has no family of its own. */
  familyId: Id | null;
  ontologyVersionId: Id;
  version: number;
}

export interface ResolvedProperty {
  key: string;
  name: string;
  type: OntologyPropertyType;
  required: boolean;
  enumValues: unknown[] | null;
  isIdentifier: boolean;
  source: OntologyItemSource;
}

export interface ResolvedClass {
  key: string;
  name: string;
  description: string;
  /** Logical key of the parent class in the same lineage; null for roots. */
  parentKey: string | null;
  properties: ResolvedProperty[];
  source: OntologyItemSource;
  /** Introduced by a parent layer, so it is read-only in the consuming graph. */
  inherited: boolean;
  /** Deprecated classes block publish/upgrade while live entities use the key. */
  deprecated: boolean;
}

export interface ResolvedRelation {
  key: string;
  name: string;
  subjectClassKey: string | null;
  objectClassKey: string | null;
  matchWeight: number;
  excludesMatching: boolean;
  source: OntologyItemSource;
  inherited: boolean;
}

/** One locked member version referenced by an EOV (archived members included). */
export interface ResolvedOntologyMember {
  ontologyVersionId: Id;
  /** Null only for the graph-local layer before the EOV writer strips it. */
  familyId: Id | null;
  layer: OntologyLayer;
  version: number;
}

/**
 * Immutable resolved snapshot stored on an EOV (`resolved_view`). Definition
 * level only; graph-local definitions are materialized here by the EOV writer
 * (task 0.3) and are not member-table rows.
 */
export interface ResolvedOntologyView {
  schemaVersion: number;
  classes: ResolvedClass[];
  relations: ResolvedRelation[];
  /** Declarative rules merged additively across layers (schemaVersion 2+). */
  rules: ResolvedRule[];
  members: ResolvedOntologyMember[];
}

export const RESOLVED_ONTOLOGY_SCHEMA_VERSION = 2;

/**
 * Runtime guard for stored JSONB snapshots: accepts v1 (rules absent, treated
 * as empty) and v2 (rules array required). Legacy or malformed views fail
 * cleanly at the read boundary instead of crashing at first item access.
 */
export function isResolvedOntologyView(raw: unknown): raw is ResolvedOntologyView {
  if (typeof raw !== "object" || raw === null) return false;
  const view = raw as Partial<ResolvedOntologyView>;
  const base =
    Array.isArray(view.classes) && Array.isArray(view.relations) && Array.isArray(view.members);
  if (!base) return false;
  if (view.schemaVersion === 1) return true;
  return view.schemaVersion === RESOLVED_ONTOLOGY_SCHEMA_VERSION && Array.isArray(view.rules);
}

/**
 * Read-side normalization to the current schema: a stored v1 snapshot gains an
 * empty `rules` array in memory only. The stored JSON and its content_hash are
 * never rewritten; new EOVs are written as v2 and hash the v2 view.
 */
export function normalizeResolvedOntologyView(raw: unknown): ResolvedOntologyView {
  if (!isResolvedOntologyView(raw)) {
    throw new AppError("internal_error", 500, "unsupported resolved ontology view");
  }
  const view = raw as ResolvedOntologyView;
  return {
    schemaVersion: RESOLVED_ONTOLOGY_SCHEMA_VERSION,
    classes: view.classes.map((cls) => ({ ...cls, deprecated: cls.deprecated ?? false })),
    relations: view.relations,
    rules: view.rules ?? [],
    members: view.members,
  };
}

export interface OntologyLayerProperty {
  key: string;
  name: string;
  type: OntologyPropertyType;
  required: boolean;
  enumValues: unknown[] | null;
  isIdentifier: boolean;
}

export interface OntologyLayerClass {
  key: string;
  name: string;
  description: string;
  properties: OntologyLayerProperty[];
  /** Logical parent key; undefined keeps the inherited link, null clears it. */
  parentKey?: string | null;
  /** Deprecation marker; undefined keeps the inherited value, defaults false. */
  deprecated?: boolean;
}

export interface OntologyLayerRelation {
  key: string;
  name: string;
  subjectClassKey: string | null;
  objectClassKey: string | null;
  matchWeight: number;
  excludesMatching: boolean;
}

/** Keys a layer attempts to drop from the inherited view; always rejected. */
export interface OntologyLayerRemovals {
  classKeys?: string[];
  relationKeys?: string[];
  properties?: Array<{ classKey: string; propertyKey: string }>;
}

/** One ontology version's definitions plus its provenance, ordered root -> leaf. */
export interface OntologyLayerDefinition {
  source: OntologyItemSource;
  classes: OntologyLayerClass[];
  relations: OntologyLayerRelation[];
  /** Declarative rules contributed by this layer; defaults to empty. */
  rules?: OntologyLayerRule[];
  removals?: OntologyLayerRemovals;
}

/**
 * Pure layered merge by logical key with tightening validation. `layers` must
 * be ordered from the root family to the leaf. The result is canonical (items
 * sorted by key) so a content hash over it is stable.
 */
export function mergeOntologyLayers(layers: OntologyLayerDefinition[]): ResolvedOntologyView {
  const classes = new Map<string, ResolvedClass>();
  const relations = new Map<string, ResolvedRelation>();
  const classOrigin = new Map<string, number>();
  const relationOrigin = new Map<string, number>();
  const rules: ResolvedRule[] = [];
  const ruleOrigin = new Map<Id, number>();
  const members: ResolvedOntologyMember[] = [];
  const lastIndex = layers.length - 1;

  layers.forEach((layer, index) => {
    members.push({
      ontologyVersionId: layer.source.ontologyVersionId,
      familyId: layer.source.familyId,
      layer: layer.source.layer,
      version: layer.source.version,
    });
    // Removals are checked against the accumulated (ancestor) view only, so a
    // layer may never drop an item it inherited.
    rejectRemovals(layer, classes, relations);

    for (const cls of layer.classes) {
      const existing = classes.get(cls.key);
      if (existing === undefined) {
        classOrigin.set(cls.key, index);
        classes.set(cls.key, {
          key: cls.key,
          name: cls.name,
          description: cls.description,
          parentKey: cls.parentKey ?? null,
          properties: cls.properties.map((property) => toResolvedProperty(property, layer.source)),
          source: layer.source,
          inherited: false,
          deprecated: cls.deprecated ?? false,
        });
        continue;
      }
      // Re-declaring a key may rename it and tighten its properties.
      existing.name = cls.name;
      existing.description = cls.description;
      existing.source = layer.source;
      if (cls.parentKey !== undefined) existing.parentKey = cls.parentKey;
      if (cls.deprecated !== undefined) existing.deprecated = cls.deprecated;
      mergeProperties(existing, cls, layer.source);
    }

    for (const relation of layer.relations) {
      const existing = relations.get(relation.key);
      if (existing === undefined) {
        relationOrigin.set(relation.key, index);
        relations.set(relation.key, {
          key: relation.key,
          name: relation.name,
          subjectClassKey: relation.subjectClassKey,
          objectClassKey: relation.objectClassKey,
          matchWeight: relation.matchWeight,
          excludesMatching: relation.excludesMatching,
          source: layer.source,
          inherited: false,
        });
        continue;
      }
      // Subject/object class keys are the relation's type; they cannot change.
      if (
        existing.subjectClassKey !== relation.subjectClassKey ||
        existing.objectClassKey !== relation.objectClassKey
      ) {
        throw conflict(`relation '${relation.key}' cannot change subject/object class`);
      }
      existing.name = relation.name;
      existing.matchWeight = relation.matchWeight;
      existing.excludesMatching = relation.excludesMatching;
      existing.source = layer.source;
    }

    // Rules merge additively: every layer contributes its rules unchanged.
    for (const layerRule of layer.rules ?? []) {
      ruleOrigin.set(layerRule.id, index);
      rules.push({
        id: layerRule.id,
        severity: layerRule.severity,
        rule: layerRule.rule,
        source: layer.source,
        inherited: false,
      });
    }
  });

  // Parent links fail closed: every parent must resolve in the merged view and
  // the hierarchy must stay acyclic (a cycle would truncate ancestry walks).
  for (const cls of classes.values()) {
    if (cls.parentKey !== null && !classes.has(cls.parentKey)) {
      throw conflict(`class '${cls.key}' references unknown parent '${cls.parentKey}'`);
    }
  }
  for (const cls of classes.values()) {
    const seen = new Set<string>();
    let current: ResolvedClass | undefined = cls;
    while (current !== undefined) {
      if (seen.has(current.key)) {
        throw conflict(`class hierarchy contains a cycle at '${current.key}'`);
      }
      seen.add(current.key);
      current = current.parentKey === null ? undefined : classes.get(current.parentKey);
    }
  }

  for (const [key, cls] of classes) {
    cls.inherited = (classOrigin.get(key) ?? lastIndex) < lastIndex;
    cls.properties.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  for (const [key, relation] of relations) {
    relation.inherited = (relationOrigin.get(key) ?? lastIndex) < lastIndex;
  }

  // Rules: inheritance flag from the contributing layer, deterministic order by
  // (source version id, rule id) so the content hash is stable, and fail-closed
  // reference checks against the fully merged classes/relations.
  const mergedView: ResolvedOntologyView = {
    schemaVersion: RESOLVED_ONTOLOGY_SCHEMA_VERSION,
    classes: [...classes.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    relations: [...relations.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    rules: [],
    members,
  };
  for (const rule of rules) {
    rule.inherited = (ruleOrigin.get(rule.id) ?? lastIndex) < lastIndex;
    rejectDanglingRuleRefs(rule.rule, mergedView);
  }
  mergedView.rules = rules.sort((a, b) =>
    a.source.ontologyVersionId !== b.source.ontologyVersionId
      ? a.source.ontologyVersionId - b.source.ontologyVersionId
      : a.id - b.id,
  );
  return mergedView;
}

/** Fail closed when a rule references a class/property/relation absent from the merged view. */
function rejectDanglingRuleRefs(rule: OntologyRule, view: ResolvedOntologyView): void {
  const classKeys = new Set(view.classes.map((c) => c.key));
  const relationKeys = new Set(view.relations.map((r) => r.key));
  const hasProperty = (classKey: string, propertyKey: string): boolean =>
    effectiveProperties(view, classKey).some((p) => p.key === propertyKey);
  const requireClass = (key: string): void => {
    if (!classKeys.has(key)) throw conflict(`rule references unknown class '${key}'`);
  };
  const requireProperty = (classKey: string, propertyKey: string): void => {
    requireClass(classKey);
    if (!hasProperty(classKey, propertyKey)) {
      throw conflict(`rule references unknown property '${classKey}.${propertyKey}'`);
    }
  };
  switch (rule.kind) {
    case "property_comparison":
    case "property_range":
    case "property_regex":
    case "property_enum":
      requireProperty(rule.class_key, rule.property_key);
      break;
    case "conditional_required":
      requireProperty(rule.class_key, rule.when.property_key);
      for (const key of rule.required_property_keys) requireProperty(rule.class_key, key);
      break;
    case "relation_cardinality":
      if (!relationKeys.has(rule.relation_key)) {
        throw conflict(`rule references unknown relation '${rule.relation_key}'`);
      }
      if (rule.subject_class_key !== undefined) requireClass(rule.subject_class_key);
      if (rule.object_class_key !== undefined) requireClass(rule.object_class_key);
      break;
    case "fact_validity_non_overlap":
      if (rule.class_key !== undefined) requireClass(rule.class_key);
      if (rule.property_key !== undefined && rule.class_key !== undefined) {
        requireProperty(rule.class_key, rule.property_key);
      }
      break;
  }
}

function rejectRemovals(
  layer: OntologyLayerDefinition,
  classes: Map<string, ResolvedClass>,
  relations: Map<string, ResolvedRelation>,
): void {
  const removals = layer.removals;
  if (removals === undefined) return;
  for (const key of removals.classKeys ?? []) {
    if (classes.has(key)) throw conflict(`cannot delete inherited class '${key}'`);
  }
  for (const key of removals.relationKeys ?? []) {
    if (relations.has(key)) throw conflict(`cannot delete inherited relation '${key}'`);
  }
  for (const { classKey, propertyKey } of removals.properties ?? []) {
    const cls = classes.get(classKey);
    if (cls !== undefined && cls.properties.some((property) => property.key === propertyKey)) {
      throw conflict(`cannot delete inherited property '${classKey}.${propertyKey}'`);
    }
  }
}

function mergeProperties(
  existing: ResolvedClass,
  cls: OntologyLayerClass,
  source: OntologyItemSource,
): void {
  const byKey = new Map(existing.properties.map((property) => [property.key, property]));
  for (const property of cls.properties) {
    const previous = byKey.get(property.key);
    if (previous === undefined) {
      const resolved = toResolvedProperty(property, source);
      existing.properties.push(resolved);
      byKey.set(property.key, resolved);
      continue;
    }
    if (previous.type !== property.type) {
      throw conflict(`property '${cls.key}.${property.key}' cannot change type`);
    }
    if (previous.required && !property.required) {
      throw conflict(`property '${cls.key}.${property.key}' cannot relax required`);
    }
    if (previous.enumValues !== null) {
      if (property.enumValues === null) {
        throw conflict(`property '${cls.key}.${property.key}' cannot relax enum`);
      }
      if (!isSubset(property.enumValues, previous.enumValues)) {
        throw conflict(`property '${cls.key}.${property.key}' cannot expand enum`);
      }
    }
    previous.name = property.name;
    previous.required = previous.required || property.required;
    previous.enumValues = property.enumValues !== null ? property.enumValues : previous.enumValues;
    previous.isIdentifier = property.isIdentifier;
    previous.source = source;
  }
}

function toResolvedProperty(
  property: OntologyLayerProperty,
  source: OntologyItemSource,
): ResolvedProperty {
  return {
    key: property.key,
    name: property.name,
    type: property.type,
    required: property.required,
    enumValues: property.enumValues,
    isIdentifier: property.isIdentifier,
    source,
  };
}

function isSubset(child: unknown[], parent: unknown[]): boolean {
  return child.every((value) => parent.some((candidate) => sameValue(candidate, value)));
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

function conflict(message: string): AppError {
  return new AppError("ontology_conflict", 422, message);
}

/** Pure value primitives shared by every validation path (single definition). */
export function isEmptyValue(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

export function matchesPropertyType(type: OntologyPropertyType, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "bool":
      return typeof value === "boolean";
    case "time":
      return typeof value === "string" && !Number.isNaN(Date.parse(value));
  }
}

export function matchesEnum(enumValues: unknown[], value: unknown): boolean {
  return enumValues.some((candidate) => sameValue(candidate, value));
}

/** Ancestry keys of a class in a resolved view, nearest-first, self included. */
export function classAncestryKeys(view: ResolvedOntologyView, classKey: string): string[] {
  const byKey = new Map(view.classes.map((cls) => [cls.key, cls]));
  const ancestry: string[] = [];
  const seen = new Set<string>();
  let current = byKey.get(classKey);
  while (current !== undefined && !seen.has(current.key)) {
    seen.add(current.key);
    ancestry.push(current.key);
    current = current.parentKey === null ? undefined : byKey.get(current.parentKey);
  }
  return ancestry;
}

/** Effective properties of a class: nearest ancestor wins per logical key. */
export function effectiveProperties(view: ResolvedOntologyView, classKey: string): ResolvedProperty[] {
  const byKey = new Map(view.classes.map((cls) => [cls.key, cls]));
  const merged = new Map<string, ResolvedProperty>();
  for (const key of classAncestryKeys(view, classKey)) {
    for (const property of byKey.get(key)?.properties ?? []) {
      if (!merged.has(property.key)) merged.set(property.key, property);
    }
  }
  return [...merged.values()];
}

/** Whether a class is the ancestor itself or one of its descendants. */
export function isDescendantOf(view: ResolvedOntologyView, classKey: string, ancestorKey: string): boolean {
  return classAncestryKeys(view, classKey).includes(ancestorKey);
}

/** Every class key in the scope of an ancestor (itself plus all descendants). */
export function descendantClassKeys(view: ResolvedOntologyView, ancestorKey: string): string[] {
  return view.classes
    .filter((cls) => isDescendantOf(view, cls.key, ancestorKey))
    .map((cls) => cls.key);
}
