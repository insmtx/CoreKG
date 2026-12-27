import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { OntologyPropertyType } from "./ontology.js";
import {
  effectiveProperties,
  isEmptyValue,
  isDescendantOf,
  matchesEnum,
  matchesPropertyType,
  type OntologyItemSource,
  type ResolvedOntologyView,
  type ResolvedProperty,
} from "./ontology-resolution.js";

/**
 * Declarative ontology rule DSL (task 2.1, design §6.1). One expression is
 * stored per `ontology_rules.expr_json` as `{schema_version: 1, kind, ...}`.
 * Parsing and evaluation are pure: DB-backed reads (live relation counts, fact
 * overlap) are supplied by the application layer through ports, never inline
 * SQL here. Property/conditional rules apply to the target class and its
 * descendants; relation/fact rules resolve keys through the effective view.
 */

export const ONTOLOGY_RULE_SCHEMA_VERSION = 1;

export type OntologyRuleKind =
  | "property_comparison"
  | "property_range"
  | "property_regex"
  | "property_enum"
  | "conditional_required"
  | "relation_cardinality"
  | "fact_validity_non_overlap";

export type ComparisonOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte";
export type ConditionOp = "eq" | "ne" | "exists" | "absent";
export type RuleSeverity = "error" | "warning";

export interface PropertyComparisonRule {
  schema_version: 1;
  kind: "property_comparison";
  class_key: string;
  property_key: string;
  op: ComparisonOp;
  value: unknown;
}

export interface PropertyRangeRule {
  schema_version: 1;
  kind: "property_range";
  class_key: string;
  property_key: string;
  min?: unknown;
  max?: unknown;
  /** Boundary equality counts as inside the range; defaults to true. */
  inclusive?: boolean;
}

export interface PropertyRegexRule {
  schema_version: 1;
  kind: "property_regex";
  class_key: string;
  property_key: string;
  pattern: string;
  flags?: string;
}

export interface PropertyEnumRule {
  schema_version: 1;
  kind: "property_enum";
  class_key: string;
  property_key: string;
  values: unknown[];
}

export interface ConditionalRequiredRule {
  schema_version: 1;
  kind: "conditional_required";
  class_key: string;
  when: { property_key: string; op: ConditionOp; value?: unknown };
  required_property_keys: string[];
}

export interface RelationCardinalityRule {
  schema_version: 1;
  kind: "relation_cardinality";
  relation_key: string;
  subject_class_key?: string;
  object_class_key?: string;
  min?: number;
  max?: number;
  unique?: boolean;
}

export interface FactValidityNonOverlapRule {
  schema_version: 1;
  kind: "fact_validity_non_overlap";
  class_key?: string;
  property_key?: string;
}

export type OntologyRule =
  | PropertyComparisonRule
  | PropertyRangeRule
  | PropertyRegexRule
  | PropertyEnumRule
  | ConditionalRequiredRule
  | RelationCardinalityRule
  | FactValidityNonOverlapRule;

/** One rule as carried by a merge layer; provenance is added during merge. */
export interface OntologyLayerRule {
  id: Id;
  severity: RuleSeverity;
  rule: OntologyRule;
}

/** One rule in the resolved EOV view, with provenance and inheritance flag. */
export interface ResolvedRule {
  id: Id;
  severity: RuleSeverity;
  rule: OntologyRule;
  source: OntologyItemSource;
  inherited: boolean;
}

/** A save-time validation problem; aggregated into `ontology_rule_invalid`. */
export interface RuleSaveError {
  code: string;
  message: string;
  path: string;
}

/** A runtime rule violation; error severity blocks writes, warning is advisory. */
export interface RuleViolation {
  ruleId: Id;
  ruleKind: OntologyRuleKind;
  severity: RuleSeverity;
  message: string;
  field: string;
  objectType: "entity" | "relation" | "fact";
}

const COMPARISON_OPS: ComparisonOp[] = ["eq", "ne", "gt", "gte", "lt", "lte"];
const CONDITION_OPS: ConditionOp[] = ["eq", "ne", "exists", "absent"];
const ORDERED_TYPES: OntologyPropertyType[] = ["number", "time"];

function invalid(errors: RuleSaveError[]): AppError {
  return new AppError("ontology_rule_invalid", 422, "ontology rule invalid", { errors });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(raw: Record<string, unknown>, field: string, errors: RuleSaveError[]): string {
  const value = raw[field];
  if (typeof value !== "string" || value === "") {
    errors.push({ code: "invalid_field", message: `${field} must be a non-empty string`, path: field });
    return "";
  }
  return value;
}

/**
 * Parses and shape-validates one stored expression. Checks intrinsic
 * constraints (field shapes, regex compile, bound ordering) that do not need
 * the effective view; reference/type compatibility is checked separately by
 * `validateRuleAgainstView`. Throws `ontology_rule_invalid` (422) on failure.
 */
export function parseOntologyRule(raw: unknown): OntologyRule {
  const errors: RuleSaveError[] = [];
  if (!isRecord(raw)) {
    throw invalid([{ code: "invalid_rule", message: "rule must be an object", path: "" }]);
  }
  if (raw.schema_version !== ONTOLOGY_RULE_SCHEMA_VERSION) {
    errors.push({ code: "invalid_schema_version", message: "schema_version must be 1", path: "schema_version" });
  }
  const kind = raw.kind;
  if (typeof kind !== "string") {
    errors.push({ code: "invalid_kind", message: "kind must be a string", path: "kind" });
    throw invalid(errors);
  }

  switch (kind) {
    case "property_comparison": {
      const classKey = requireString(raw, "class_key", errors);
      const propertyKey = requireString(raw, "property_key", errors);
      const op = raw.op;
      if (typeof op !== "string" || !COMPARISON_OPS.includes(op as ComparisonOp)) {
        errors.push({ code: "invalid_op", message: `op must be one of ${COMPARISON_OPS.join(", ")}`, path: "op" });
      }
      if (!("value" in raw)) {
        errors.push({ code: "invalid_field", message: "value is required", path: "value" });
      }
      if (errors.length > 0) throw invalid(errors);
      return { schema_version: 1, kind, class_key: classKey, property_key: propertyKey, op: op as ComparisonOp, value: raw.value };
    }
    case "property_range": {
      const classKey = requireString(raw, "class_key", errors);
      const propertyKey = requireString(raw, "property_key", errors);
      const hasMin = "min" in raw && raw.min !== undefined;
      const hasMax = "max" in raw && raw.max !== undefined;
      if (!hasMin && !hasMax) {
        errors.push({ code: "invalid_bounds", message: "at least one of min/max is required", path: "min" });
      }
      if (raw.inclusive !== undefined && typeof raw.inclusive !== "boolean") {
        errors.push({ code: "invalid_field", message: "inclusive must be a boolean", path: "inclusive" });
      }
      if (hasMin && hasMax && compareValues(raw.min, raw.max) > 0) {
        errors.push({ code: "invalid_bounds", message: "min must not exceed max", path: "min" });
      }
      if (errors.length > 0) throw invalid(errors);
      return {
        schema_version: 1, kind, class_key: classKey, property_key: propertyKey,
        ...(hasMin ? { min: raw.min } : {}),
        ...(hasMax ? { max: raw.max } : {}),
        ...(typeof raw.inclusive === "boolean" ? { inclusive: raw.inclusive } : {}),
      };
    }
    case "property_regex": {
      const classKey = requireString(raw, "class_key", errors);
      const propertyKey = requireString(raw, "property_key", errors);
      const pattern = requireString(raw, "pattern", errors);
      const flags = raw.flags;
      if (flags !== undefined && typeof flags !== "string") {
        errors.push({ code: "invalid_field", message: "flags must be a string", path: "flags" });
      }
      if (errors.length > 0) throw invalid(errors);
      try {
        new RegExp(pattern, typeof flags === "string" ? flags : undefined);
      } catch {
        throw invalid([{ code: "invalid_regex", message: "pattern does not compile", path: "pattern" }]);
      }
      return {
        schema_version: 1, kind, class_key: classKey, property_key: propertyKey, pattern,
        ...(typeof flags === "string" ? { flags } : {}),
      };
    }
    case "property_enum": {
      const classKey = requireString(raw, "class_key", errors);
      const propertyKey = requireString(raw, "property_key", errors);
      const values = raw.values;
      const valuesOk = Array.isArray(values) && values.length > 0;
      if (!valuesOk) {
        errors.push({ code: "invalid_values", message: "values must be a non-empty array", path: "values" });
      }
      if (errors.length > 0) throw invalid(errors);
      return { schema_version: 1, kind, class_key: classKey, property_key: propertyKey, values: valuesOk ? values : [] };
    }
    case "conditional_required": {
      const classKey = requireString(raw, "class_key", errors);
      const when = raw.when;
      if (!isRecord(when)) {
        errors.push({ code: "invalid_when", message: "when must be an object", path: "when" });
      } else {
        requireString(when, "property_key", errors);
        const op = when.op;
        if (typeof op !== "string" || !CONDITION_OPS.includes(op as ConditionOp)) {
          errors.push({ code: "invalid_op", message: `when.op must be one of ${CONDITION_OPS.join(", ")}`, path: "when.op" });
        }
        if ((op === "eq" || op === "ne") && !("value" in when)) {
          errors.push({ code: "invalid_when", message: "when.value is required for eq/ne", path: "when.value" });
        }
      }
      const required = raw.required_property_keys;
      if (!Array.isArray(required) || required.length === 0 || required.some((k) => typeof k !== "string" || k === "")) {
        errors.push({ code: "invalid_required", message: "required_property_keys must be a non-empty string array", path: "required_property_keys" });
      }
      if (errors.length > 0) throw invalid(errors);
      const w = when as Record<string, unknown>;
      return {
        schema_version: 1, kind, class_key: classKey,
        when: {
          property_key: w.property_key as string,
          op: w.op as ConditionOp,
          ...("value" in w ? { value: w.value } : {}),
        },
        required_property_keys: required as string[],
      };
    }
    case "relation_cardinality": {
      const relationKey = requireString(raw, "relation_key", errors);
      const min = raw.min;
      const max = raw.max;
      const unique = raw.unique;
      const hasMin = min !== undefined;
      const hasMax = max !== undefined;
      const hasUnique = unique !== undefined;
      if (!hasMin && !hasMax && !hasUnique) {
        errors.push({ code: "invalid_cardinality", message: "at least one of min/max/unique is required", path: "min" });
      }
      if (hasMin && (typeof min !== "number" || !Number.isInteger(min) || min < 0)) {
        errors.push({ code: "invalid_min", message: "min must be an integer >= 0", path: "min" });
      }
      if (hasMax && (typeof max !== "number" || !Number.isInteger(max) || max < 1)) {
        errors.push({ code: "invalid_max", message: "max must be an integer >= 1", path: "max" });
      }
      if (hasMin && hasMax && typeof min === "number" && typeof max === "number" && min > max) {
        errors.push({ code: "invalid_cardinality", message: "min must not exceed max", path: "min" });
      }
      if (hasUnique && typeof unique !== "boolean") {
        errors.push({ code: "invalid_unique", message: "unique must be a boolean", path: "unique" });
      }
      for (const field of ["subject_class_key", "object_class_key"] as const) {
        if (raw[field] !== undefined && (typeof raw[field] !== "string" || raw[field] === "")) {
          errors.push({ code: "invalid_field", message: `${field} must be a non-empty string`, path: field });
        }
      }
      if (errors.length > 0) throw invalid(errors);
      return {
        schema_version: 1, kind, relation_key: relationKey,
        ...(typeof raw.subject_class_key === "string" ? { subject_class_key: raw.subject_class_key } : {}),
        ...(typeof raw.object_class_key === "string" ? { object_class_key: raw.object_class_key } : {}),
        ...(hasMin ? { min: min as number } : {}),
        ...(hasMax ? { max: max as number } : {}),
        ...(hasUnique ? { unique: unique as boolean } : {}),
      };
    }
    case "fact_validity_non_overlap": {
      for (const field of ["class_key", "property_key"] as const) {
        if (raw[field] !== undefined && (typeof raw[field] !== "string" || raw[field] === "")) {
          errors.push({ code: "invalid_field", message: `${field} must be a non-empty string`, path: field });
        }
      }
      if (errors.length > 0) throw invalid(errors);
      return {
        schema_version: 1, kind,
        ...(typeof raw.class_key === "string" ? { class_key: raw.class_key } : {}),
        ...(typeof raw.property_key === "string" ? { property_key: raw.property_key } : {}),
      };
    }
    default:
      throw invalid([{ code: "invalid_kind", message: `unknown rule kind '${kind}'`, path: "kind" }]);
  }
}

/**
 * Checks every class/property/relation reference against the merged effective
 * view and validates value-type compatibility. Returns aggregated save errors
 * (empty when the rule is valid). Pure; the caller supplies the resolved view.
 */
export function validateRuleAgainstView(rule: OntologyRule, view: ResolvedOntologyView): RuleSaveError[] {
  const errors: RuleSaveError[] = [];
  const classKeys = new Set(view.classes.map((c) => c.key));
  const relationKeys = new Set(view.relations.map((r) => r.key));

  const propertyOf = (classKey: string, propertyKey: string): ResolvedProperty | undefined =>
    effectiveProperties(view, classKey).find((p) => p.key === propertyKey);

  const requireClass = (classKey: string, path: string): void => {
    if (!classKeys.has(classKey)) {
      errors.push({ code: "unknown_class", message: `class '${classKey}' is not in the effective view`, path });
    }
  };
  const requireProperty = (classKey: string, propertyKey: string, path: string): ResolvedProperty | undefined => {
    requireClass(classKey, path);
    const property = propertyOf(classKey, propertyKey);
    if (classKeys.has(classKey) && property === undefined) {
      errors.push({ code: "unknown_property", message: `property '${classKey}.${propertyKey}' is not in the effective view`, path });
    }
    return property;
  };

  switch (rule.kind) {
    case "property_comparison": {
      const property = requireProperty(rule.class_key, rule.property_key, "property_key");
      if (property !== undefined) {
        if (!matchesPropertyType(property.type, rule.value)) {
          errors.push({ code: "value_type_mismatch", message: `value does not match property type '${property.type}'`, path: "value" });
        }
        if (["gt", "gte", "lt", "lte"].includes(rule.op) && !ORDERED_TYPES.includes(property.type)) {
          errors.push({ code: "invalid_op", message: `op '${rule.op}' requires a number or time property`, path: "op" });
        }
        if (property.enumValues !== null && !matchesEnum(property.enumValues, rule.value)) {
          errors.push({ code: "value_type_mismatch", message: "value is outside the property enum", path: "value" });
        }
      }
      break;
    }
    case "property_range": {
      const property = requireProperty(rule.class_key, rule.property_key, "property_key");
      if (property !== undefined) {
        if (!ORDERED_TYPES.includes(property.type)) {
          errors.push({ code: "invalid_type", message: "property_range requires a number or time property", path: "property_key" });
        }
        for (const bound of ["min", "max"] as const) {
          const value = rule[bound];
          if (value !== undefined && !matchesPropertyType(property.type, value)) {
            errors.push({ code: "value_type_mismatch", message: `${bound} does not match property type '${property.type}'`, path: bound });
          }
        }
      }
      break;
    }
    case "property_regex": {
      const property = requireProperty(rule.class_key, rule.property_key, "property_key");
      if (property !== undefined && property.type !== "string") {
        errors.push({ code: "invalid_type", message: "property_regex requires a string property", path: "property_key" });
      }
      break;
    }
    case "property_enum": {
      const property = requireProperty(rule.class_key, rule.property_key, "property_key");
      if (property !== undefined) {
        rule.values.forEach((value, index) => {
          if (!matchesPropertyType(property.type, value)) {
            errors.push({ code: "value_type_mismatch", message: `values[${index}] does not match property type '${property.type}'`, path: `values.${index}` });
          }
        });
        if (property.enumValues !== null && !rule.values.every((v) => matchesEnum(property.enumValues!, v))) {
          errors.push({ code: "value_type_mismatch", message: "values must be a subset of the property enum", path: "values" });
        }
      }
      break;
    }
    case "conditional_required": {
      requireClass(rule.class_key, "class_key");
      const whenProperty = propertyOf(rule.class_key, rule.when.property_key);
      if (classKeys.has(rule.class_key) && whenProperty === undefined) {
        errors.push({ code: "unknown_property", message: `when.property_key '${rule.when.property_key}' is not in the effective view`, path: "when.property_key" });
      }
      if (whenProperty !== undefined && (rule.when.op === "eq" || rule.when.op === "ne") && !matchesPropertyType(whenProperty.type, rule.when.value)) {
        errors.push({ code: "value_type_mismatch", message: "when.value does not match the property type", path: "when.value" });
      }
      for (const key of rule.required_property_keys) {
        if (classKeys.has(rule.class_key) && propertyOf(rule.class_key, key) === undefined) {
          errors.push({ code: "unknown_property", message: `required property '${rule.class_key}.${key}' is not in the effective view`, path: "required_property_keys" });
        }
      }
      break;
    }
    case "relation_cardinality": {
      if (!relationKeys.has(rule.relation_key)) {
        errors.push({ code: "unknown_relation", message: `relation '${rule.relation_key}' is not in the effective view`, path: "relation_key" });
      }
      if (rule.subject_class_key !== undefined) requireClass(rule.subject_class_key, "subject_class_key");
      if (rule.object_class_key !== undefined) requireClass(rule.object_class_key, "object_class_key");
      break;
    }
    case "fact_validity_non_overlap": {
      if (rule.class_key !== undefined) requireClass(rule.class_key, "class_key");
      if (rule.property_key !== undefined) {
        if (rule.class_key !== undefined) {
          if (classKeys.has(rule.class_key) && propertyOf(rule.class_key, rule.property_key) === undefined) {
            errors.push({ code: "unknown_property", message: `property '${rule.class_key}.${rule.property_key}' is not in the effective view`, path: "property_key" });
          }
        } else if (!view.classes.some((c) => c.properties.some((p) => p.key === rule.property_key))) {
          errors.push({ code: "unknown_property", message: `property '${rule.property_key}' is not declared by any class`, path: "property_key" });
        }
      }
      break;
    }
  }
  return errors;
}

/** Numeric/time-aware ordering: returns <0, 0 or >0. Non-orderable values compare as 0. */
function compareValues(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") {
    const da = Date.parse(a);
    const db = Date.parse(b);
    if (!Number.isNaN(da) && !Number.isNaN(db)) return da - db;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  return 0;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

function comparisonHolds(op: ComparisonOp, actual: unknown, expected: unknown): boolean {
  switch (op) {
    case "eq": return sameValue(actual, expected);
    case "ne": return !sameValue(actual, expected);
    case "gt": return compareValues(actual, expected) > 0;
    case "gte": return compareValues(actual, expected) >= 0;
    case "lt": return compareValues(actual, expected) < 0;
    case "lte": return compareValues(actual, expected) <= 0;
  }
}

function conditionHolds(op: ConditionOp, actual: unknown, expected: unknown): boolean {
  switch (op) {
    case "exists": return !isEmptyValue(actual);
    case "absent": return isEmptyValue(actual);
    case "eq": return sameValue(actual, expected);
    case "ne": return !sameValue(actual, expected);
  }
}

/** Whether a property/conditional rule targets this class (self or descendant). */
function ruleTargetsClass(view: ResolvedOntologyView, ruleClassKey: string, classKey: string): boolean {
  return isDescendantOf(view, classKey, ruleClassKey);
}

/**
 * Evaluates property/conditional rules for one entity write. Pure: takes the
 * resolved view, the entity's class key and its properties. Returns every
 * violation (error and warning); the caller decides what blocks.
 */
export function entityRuleViolations(
  rules: ResolvedRule[],
  view: ResolvedOntologyView,
  classKey: string,
  properties: Record<string, unknown>,
): RuleViolation[] {
  const violations: RuleViolation[] = [];
  const valueOf = (key: string): unknown => properties[key];

  for (const resolved of rules) {
    const rule = resolved.rule;
    const base = { ruleId: resolved.id, ruleKind: rule.kind, severity: resolved.severity, objectType: "entity" as const };
    switch (rule.kind) {
      case "property_comparison": {
        if (!ruleTargetsClass(view, rule.class_key, classKey)) break;
        const value = valueOf(rule.property_key);
        if (isEmptyValue(value)) break;
        if (!comparisonHolds(rule.op, value, rule.value)) {
          violations.push({ ...base, field: rule.property_key, message: `property '${rule.property_key}' must be ${rule.op} ${JSON.stringify(rule.value)}` });
        }
        break;
      }
      case "property_range": {
        if (!ruleTargetsClass(view, rule.class_key, classKey)) break;
        const value = valueOf(rule.property_key);
        if (isEmptyValue(value)) break;
        const inclusive = rule.inclusive ?? true;
        if (rule.min !== undefined) {
          const cmp = compareValues(value, rule.min);
          if (cmp < 0 || (!inclusive && cmp === 0)) {
            violations.push({ ...base, field: rule.property_key, message: `property '${rule.property_key}' must be >= ${JSON.stringify(rule.min)}` });
            break;
          }
        }
        if (rule.max !== undefined) {
          const cmp = compareValues(value, rule.max);
          if (cmp > 0 || (!inclusive && cmp === 0)) {
            violations.push({ ...base, field: rule.property_key, message: `property '${rule.property_key}' must be <= ${JSON.stringify(rule.max)}` });
          }
        }
        break;
      }
      case "property_regex": {
        if (!ruleTargetsClass(view, rule.class_key, classKey)) break;
        const value = valueOf(rule.property_key);
        if (isEmptyValue(value)) break;
        if (typeof value !== "string") break;
        const regex = new RegExp(rule.pattern, rule.flags);
        if (!regex.test(value)) {
          violations.push({ ...base, field: rule.property_key, message: `property '${rule.property_key}' must match /${rule.pattern}/${rule.flags ?? ""}` });
        }
        break;
      }
      case "property_enum": {
        if (!ruleTargetsClass(view, rule.class_key, classKey)) break;
        const value = valueOf(rule.property_key);
        if (isEmptyValue(value)) break;
        if (!rule.values.some((candidate) => sameValue(candidate, value))) {
          violations.push({ ...base, field: rule.property_key, message: `property '${rule.property_key}' must be one of the allowed values` });
        }
        break;
      }
      case "conditional_required": {
        if (!ruleTargetsClass(view, rule.class_key, classKey)) break;
        const trigger = valueOf(rule.when.property_key);
        if (!conditionHolds(rule.when.op, trigger, rule.when.value)) break;
        for (const key of rule.required_property_keys) {
          if (isEmptyValue(valueOf(key))) {
            violations.push({ ...base, field: key, message: `property '${key}' is required when '${rule.when.property_key}' ${rule.when.op}${rule.when.value === undefined ? "" : ` ${JSON.stringify(rule.when.value)}`}` });
          }
        }
        break;
      }
      default:
        break;
    }
  }
  return violations;
}

/** Live-relation facts supplied by the application layer for cardinality rules. */
export interface RelationRuleFacts {
  /** Live edges sharing the subject (key + endpoint filtered), excluding the updated row. */
  subjectEdgeCount: number;
  /** Whether a second live edge exists for the same (subject, key, object). */
  duplicateExists: boolean;
}

/**
 * Whether a cardinality rule applies to one new edge: both endpoints must fall
 * in the rule's class scope (the class itself or a descendant). An undefined
 * scope accepts any class; a null endpoint class only matches an undefined scope.
 */
export function relationRuleApplies(
  view: ResolvedOntologyView,
  rule: RelationCardinalityRule,
  subjectClassKey: string | null,
  objectClassKey: string | null,
): boolean {
  const matches = (declared: string | undefined, actual: string | null): boolean =>
    declared === undefined || (actual !== null && isDescendantOf(view, actual, declared));
  return matches(rule.subject_class_key, subjectClassKey) && matches(rule.object_class_key, objectClassKey);
}

/**
 * Evaluates relation_cardinality rules for one relation write. The count
 * reflects the state after the write (existing edges + the one being written).
 * Pure: DB-derived counts are supplied by the caller. `min` is a graph
 * completeness target enforced only at impact/publish/upgrade — never here, so
 * adding edges toward `min` is always allowed.
 */
export function relationRuleViolations(
  rules: ResolvedRule[],
  relationKey: string,
  facts: RelationRuleFacts,
): RuleViolation[] {
  const violations: RuleViolation[] = [];
  const countAfterWrite = facts.subjectEdgeCount + 1;
  for (const resolved of rules) {
    const rule = resolved.rule;
    if (rule.kind !== "relation_cardinality" || rule.relation_key !== relationKey) continue;
    const base = { ruleId: resolved.id, ruleKind: rule.kind, severity: resolved.severity, objectType: "relation" as const, field: relationKey };
    if (rule.max !== undefined && countAfterWrite > rule.max) {
      violations.push({ ...base, message: `relation '${relationKey}' allows at most ${rule.max} edge(s) per subject` });
    }
    if (rule.unique === true && facts.duplicateExists) {
      violations.push({ ...base, message: `relation '${relationKey}' must be unique per (subject, object)` });
    }
  }
  return violations;
}

/**
 * Evaluates fact_validity_non_overlap rules for one fact write. `overlapExists`
 * is supplied by the application layer (live facts, same subject, half-open
 * interval overlap, excluding the updated fact). Pure.
 */
export function factRuleViolations(
  rules: ResolvedRule[],
  view: ResolvedOntologyView,
  subjectClassKey: string,
  predicate: string,
  overlapExists: boolean,
): RuleViolation[] {
  const violations: RuleViolation[] = [];
  if (!overlapExists) return violations;
  for (const resolved of rules) {
    const rule = resolved.rule;
    if (rule.kind !== "fact_validity_non_overlap") continue;
    if (rule.class_key !== undefined && !ruleTargetsClass(view, rule.class_key, subjectClassKey)) continue;
    if (rule.property_key !== undefined && rule.property_key !== predicate) continue;
    violations.push({
      ruleId: resolved.id, ruleKind: rule.kind, severity: resolved.severity, objectType: "fact",
      field: rule.property_key ?? predicate,
      message: "fact validity interval overlaps an existing live fact",
    });
  }
  return violations;
}
