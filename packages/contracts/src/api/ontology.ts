import { z } from "zod";
import {
  ontologyBindingChangeKindSchema,
  ontologyUpgradeAffectedSchema,
  ontologyUpgradeBlockerSchema,
} from "./ontology-binding.js";

/** Ontology management (task 2.1, design §6.1). snake_case DTOs; ontology and
 * family use public_id; nested child rows (classes/properties/relations/rules)
 * use numeric row ids per the baseline §11 Tag/Edge exception extension. */

export const ontologyLayerSchema = z.enum(["platform", "industry", "customer"]);
export type OntologyLayerDto = z.infer<typeof ontologyLayerSchema>;

export const ontologyVersionStatusSchema = z.enum(["draft", "active", "published", "archived"]);
export type OntologyVersionStatusDto = z.infer<typeof ontologyVersionStatusSchema>;

export const ontologyPropertyTypeSchema = z.enum(["string", "number", "time", "bool"]);
export type OntologyPropertyTypeDto = z.infer<typeof ontologyPropertyTypeSchema>;

export const ontologyRuleSeveritySchema = z.enum(["error", "warning"]);
export type OntologyRuleSeverityDto = z.infer<typeof ontologyRuleSeveritySchema>;

const comparisonOp = z.enum(["eq", "ne", "gt", "gte", "lt", "lte"]);
const conditionOp = z.enum(["eq", "ne", "exists", "absent"]);

/** Declarative rule DSL stored one expression per ontology_rules.expr_json. */
export const ontologyRuleDslSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    schema_version: z.literal(1),
    kind: z.literal("property_comparison"),
    class_key: z.string().min(1),
    property_key: z.string().min(1),
    op: comparisonOp,
    value: z.unknown(),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    kind: z.literal("property_range"),
    class_key: z.string().min(1),
    property_key: z.string().min(1),
    min: z.unknown().optional(),
    max: z.unknown().optional(),
    inclusive: z.boolean().optional(),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    kind: z.literal("property_regex"),
    class_key: z.string().min(1),
    property_key: z.string().min(1),
    pattern: z.string().min(1),
    flags: z.string().optional(),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    kind: z.literal("property_enum"),
    class_key: z.string().min(1),
    property_key: z.string().min(1),
    values: z.array(z.unknown()).min(1),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    kind: z.literal("conditional_required"),
    class_key: z.string().min(1),
    when: z.strictObject({
      property_key: z.string().min(1),
      op: conditionOp,
      value: z.unknown().optional(),
    }),
    required_property_keys: z.array(z.string().min(1)).min(1),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    kind: z.literal("relation_cardinality"),
    relation_key: z.string().min(1),
    subject_class_key: z.string().min(1).optional(),
    object_class_key: z.string().min(1).optional(),
    min: z.number().int().nonnegative().optional(),
    max: z.number().int().positive().optional(),
    unique: z.boolean().optional(),
  }),
  z.strictObject({
    schema_version: z.literal(1),
    kind: z.literal("fact_validity_non_overlap"),
    class_key: z.string().min(1).optional(),
    property_key: z.string().min(1).optional(),
  }),
]);
export type OntologyRuleDsl = z.infer<typeof ontologyRuleDslSchema>;

/** Provenance of one resolved item (public identifiers only). */
export const ontologyItemSourceSchema = z.object({
  layer: ontologyLayerSchema,
  version: z.number().int(),
  ontology_public_id: z.string(),
  family_public_id: z.string().nullable(),
});
export type OntologyItemSourceDto = z.infer<typeof ontologyItemSourceSchema>;

export const ontologyPropertySchema = z.object({
  id: z.number().int(),
  key: z.string(),
  name: z.string(),
  type: ontologyPropertyTypeSchema,
  required: z.boolean(),
  enum_values: z.array(z.unknown()).nullable(),
  is_identifier: z.boolean(),
});
export type OntologyPropertyDto = z.infer<typeof ontologyPropertySchema>;

export const ontologyClassSchema = z.object({
  id: z.number().int(),
  key: z.string(),
  name: z.string(),
  description: z.string(),
  parent_id: z.number().int().nullable(),
  parent_key: z.string().nullable(),
  deprecated: z.boolean(),
  inherited: z.boolean(),
  source: ontologyItemSourceSchema,
  properties: z.array(ontologyPropertySchema),
});
export type OntologyClassDto = z.infer<typeof ontologyClassSchema>;

export const ontologyRelationSchema = z.object({
  id: z.number().int(),
  key: z.string(),
  name: z.string(),
  subject_class_key: z.string().nullable(),
  object_class_key: z.string().nullable(),
  match_weight: z.number(),
  excludes_matching: z.boolean(),
  inherited: z.boolean(),
  source: ontologyItemSourceSchema,
});
export type OntologyRelationDto = z.infer<typeof ontologyRelationSchema>;

export const ontologyRuleEntrySchema = z.object({
  id: z.number().int(),
  severity: ontologyRuleSeveritySchema,
  rule: ontologyRuleDslSchema,
  inherited: z.boolean(),
  source: ontologyItemSourceSchema,
});
export type OntologyRuleEntryDto = z.infer<typeof ontologyRuleEntrySchema>;

export const ontologyFamilySchema = z.object({
  public_id: z.string(),
  layer: ontologyLayerSchema,
  name: z.string(),
  description: z.string(),
});
export type OntologyFamilyDto = z.infer<typeof ontologyFamilySchema>;

export const ontologyVersionChainEntrySchema = z.object({
  public_id: z.string(),
  version: z.number().int(),
  status: ontologyVersionStatusSchema,
});
export type OntologyVersionChainEntryDto = z.infer<typeof ontologyVersionChainEntrySchema>;

/** GET /v3/ontologies/:id — metadata + family + chain + effective children. */
export const ontologyDetailSchema = z.object({
  public_id: z.string(),
  layer: ontologyLayerSchema,
  name: z.string(),
  description: z.string(),
  version: z.number().int(),
  status: ontologyVersionStatusSchema,
  published_at: z.string().nullable(),
  family: ontologyFamilySchema,
  parent_family: ontologyFamilySchema.nullable(),
  version_chain: z.array(ontologyVersionChainEntrySchema),
  classes: z.array(ontologyClassSchema),
  relations: z.array(ontologyRelationSchema),
  rules: z.array(ontologyRuleEntrySchema),
});
export type OntologyDetailDto = z.infer<typeof ontologyDetailSchema>;

/** GET /v3/ontologies — one family version row. */
export const ontologySummarySchema = z.object({
  public_id: z.string(),
  layer: ontologyLayerSchema,
  name: z.string(),
  version: z.number().int(),
  status: ontologyVersionStatusSchema,
  family_public_id: z.string(),
  parent_family_public_id: z.string().nullable(),
  class_count: z.number().int().nonnegative(),
  relation_count: z.number().int().nonnegative(),
});
export type OntologySummaryDto = z.infer<typeof ontologySummarySchema>;

export const ontologyListResponseSchema = z.object({
  items: z.array(ontologySummarySchema),
});
export type OntologyListResponse = z.infer<typeof ontologyListResponseSchema>;

export const ontologyCreateSchema = z.strictObject({
  name: z.string().min(1).max(64),
  description: z.string().max(2000).optional(),
  parent_family_id: z.string().min(1).optional(),
  layer: ontologyLayerSchema.optional(),
});
export type OntologyCreateRequest = z.infer<typeof ontologyCreateSchema>;

export const ontologyUpdateSchema = z.strictObject({
  name: z.string().min(1).max(64).optional(),
  description: z.string().max(2000).optional(),
  parent_family_id: z.string().min(1).nullable().optional(),
});
export type OntologyUpdateRequest = z.infer<typeof ontologyUpdateSchema>;

export const ontologyPropertyInputSchema = z.strictObject({
  name: z.string().min(1).max(64),
  key: z.string().min(1).max(64).optional(),
  type: ontologyPropertyTypeSchema,
  required: z.boolean(),
  enum_values: z.array(z.unknown()).nullable().optional(),
  is_identifier: z.boolean().optional(),
});
export type OntologyPropertyInputDto = z.infer<typeof ontologyPropertyInputSchema>;

export const ontologyClassCreateSchema = z.strictObject({
  name: z.string().min(1).max(64),
  description: z.string().max(2000).optional(),
  parent_key: z.string().min(1).nullable().optional(),
  deprecated: z.boolean().optional(),
  properties: z.array(ontologyPropertyInputSchema).optional(),
});
export type OntologyClassCreateRequest = z.infer<typeof ontologyClassCreateSchema>;

export const ontologyClassUpdateSchema = z.strictObject({
  name: z.string().min(1).max(64).optional(),
  description: z.string().max(2000).optional(),
  deprecated: z.boolean().optional(),
  properties: z.array(ontologyPropertyInputSchema).optional(),
});
export type OntologyClassUpdateRequest = z.infer<typeof ontologyClassUpdateSchema>;

export const ontologyRelationCreateSchema = z.strictObject({
  name: z.string().min(1).max(64),
  subject_class_key: z.string().min(1).nullable().optional(),
  object_class_key: z.string().min(1).nullable().optional(),
  match_weight: z.number().optional(),
  excludes_matching: z.boolean().optional(),
});
export type OntologyRelationCreateRequest = z.infer<typeof ontologyRelationCreateSchema>;

export const ontologyRelationUpdateSchema = z.strictObject({
  name: z.string().min(1).max(64).optional(),
  match_weight: z.number().optional(),
  excludes_matching: z.boolean().optional(),
});
export type OntologyRelationUpdateRequest = z.infer<typeof ontologyRelationUpdateSchema>;

export const ontologyRuleCreateSchema = z.strictObject({
  severity: ontologyRuleSeveritySchema.optional(),
  rule: ontologyRuleDslSchema,
});
export type OntologyRuleCreateRequest = z.infer<typeof ontologyRuleCreateSchema>;

export const ontologyRuleUpdateSchema = z.strictObject({
  severity: ontologyRuleSeveritySchema.optional(),
  rule: ontologyRuleDslSchema.optional(),
});
export type OntologyRuleUpdateRequest = z.infer<typeof ontologyRuleUpdateSchema>;

/** One save-time validation problem (rule refs / shape / value type). */
export const ontologyValidationIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
  path: z.string(),
});
export type OntologyValidationIssueDto = z.infer<typeof ontologyValidationIssueSchema>;

/** Publish/upgrade impact report (blocked + blockers + affected counts/samples). */
export const ontologyImpactSchema = z.object({
  blocked: z.boolean(),
  blockers: z.array(ontologyUpgradeBlockerSchema),
  affected: ontologyUpgradeAffectedSchema,
});
export type OntologyImpactDto = z.infer<typeof ontologyImpactSchema>;

/** POST /v3/ontologies/:id/validate — aggregated rule validation + impact. */
export const ontologyValidateResponseSchema = z.object({
  valid: z.boolean(),
  errors: z.array(ontologyValidationIssueSchema),
  warnings: z.array(ontologyValidationIssueSchema),
  impact: ontologyImpactSchema.nullable(),
});
export type OntologyValidateResponse = z.infer<typeof ontologyValidateResponseSchema>;

/** GET /v3/graphs/:id/ontology-view (task 2.2): the bound EOV snapshot with
 * public provenance only. Resolved items are keyed logically (no row ids);
 * rules keep their numeric id per the baseline §11 exception. Graph-local
 * sources report family_public_id null. */
export const ontologyViewMemberSchema = z.object({
  layer: ontologyLayerSchema,
  version: z.number().int(),
  ontology_public_id: z.string(),
  family_public_id: z.string().nullable(),
});
export type OntologyViewMemberDto = z.infer<typeof ontologyViewMemberSchema>;

export const ontologyResolvedPropertySchema = z.object({
  key: z.string(),
  name: z.string(),
  type: ontologyPropertyTypeSchema,
  required: z.boolean(),
  enum_values: z.array(z.unknown()).nullable(),
  is_identifier: z.boolean(),
  source: ontologyItemSourceSchema,
});
export type OntologyResolvedPropertyDto = z.infer<typeof ontologyResolvedPropertySchema>;

export const ontologyResolvedClassSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  parent_key: z.string().nullable(),
  deprecated: z.boolean(),
  inherited: z.boolean(),
  source: ontologyItemSourceSchema,
  properties: z.array(ontologyResolvedPropertySchema),
});
export type OntologyResolvedClassDto = z.infer<typeof ontologyResolvedClassSchema>;

export const ontologyResolvedRelationSchema = z.object({
  key: z.string(),
  name: z.string(),
  subject_class_key: z.string().nullable(),
  object_class_key: z.string().nullable(),
  match_weight: z.number(),
  excludes_matching: z.boolean(),
  inherited: z.boolean(),
  source: ontologyItemSourceSchema,
});
export type OntologyResolvedRelationDto = z.infer<typeof ontologyResolvedRelationSchema>;

export const ontologyEffectiveViewSchema = z.object({
  eov_public_id: z.string(),
  content_hash: z.string(),
  schema_version: z.number().int(),
  created_at: z.string(),
  members: z.array(ontologyViewMemberSchema),
  classes: z.array(ontologyResolvedClassSchema),
  relations: z.array(ontologyResolvedRelationSchema),
  rules: z.array(ontologyRuleEntrySchema),
});
export type OntologyEffectiveViewDto = z.infer<typeof ontologyEffectiveViewSchema>;

/** One append-only binding event; retained across rollback, newest first. */
export const ontologyBindingHistoryEntrySchema = z.object({
  change_kind: ontologyBindingChangeKindSchema,
  from_eov_public_id: z.string().nullable(),
  to_eov_public_id: z.string(),
  reason: z.string().nullable(),
  created_at: z.string(),
});
export type OntologyBindingHistoryEntryDto = z.infer<typeof ontologyBindingHistoryEntrySchema>;

export const ontologyGraphViewResponseSchema = z.object({
  current: ontologyEffectiveViewSchema,
  history: z.array(ontologyBindingHistoryEntrySchema),
});
export type OntologyGraphViewResponse = z.infer<typeof ontologyGraphViewResponseSchema>;
