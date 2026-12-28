import { z } from "zod";

/** Object kinds an entity operation can touch (design §6.2). */
export const entityOperationTargetTypeSchema = z.enum([
  "entity",
  "relation",
  "fact",
  "event",
  "alias",
  "evidence_link",
]);
export type EntityOperationTargetTypeDto = z.infer<typeof entityOperationTargetTypeSchema>;

/** Public-safe object reference; internal ids never cross the API boundary. */
export const entityOperationTargetRefSchema = z.object({
  target_type: entityOperationTargetTypeSchema,
  target_public_id: z.string(),
});
export type EntityOperationTargetRef = z.infer<typeof entityOperationTargetRefSchema>;

export const entityOperationAffectedSchema = z.object({
  target_type: entityOperationTargetTypeSchema,
  target_public_id: z.string(),
  action: z.string(),
});
export type EntityOperationAffected = z.infer<typeof entityOperationAffectedSchema>;

export const entityOperationResultSchema = z.object({
  operation_public_id: z.string(),
  canonical_public_id: z.string().optional(),
  affected: z.array(entityOperationAffectedSchema),
});
export type EntityOperationResultDto = z.infer<typeof entityOperationResultSchema>;

export const entityOperationRevertConflictSchema = z.object({
  target: entityOperationTargetRefSchema,
  diff: z.unknown(),
});
export type EntityOperationRevertConflict = z.infer<typeof entityOperationRevertConflictSchema>;

export const entityOperationRevertResultSchema = z.object({
  operation_status: z.enum(["reverted", "partially_reverted"]),
  restored: z.array(entityOperationTargetRefSchema),
  conflicts: z.array(entityOperationRevertConflictSchema),
});
export type EntityOperationRevertResult = z.infer<typeof entityOperationRevertResultSchema>;

export const entityOperationRevertBodySchema = z.strictObject({
  idempotency_key: z.string().min(1).max(128),
  reason: z.string().min(1).max(2000),
});
export type EntityOperationRevertRequest = z.infer<typeof entityOperationRevertBodySchema>;

/** One split target: restore a merged child or create a sibling, optionally migrating objects. */
export const entitySplitSelectionSchema = z.strictObject({
  name: z.string().min(1).max(200),
  merged_entity_public_id: z.string().min(1).optional(),
  relations: z.array(z.string().min(1)).max(200).optional(),
  facts: z.array(z.string().min(1)).max(200).optional(),
  events: z.array(z.string().min(1)).max(200).optional(),
  aliases: z.array(z.string().min(1)).max(200).optional(),
});
export type EntitySplitSelection = z.infer<typeof entitySplitSelectionSchema>;

/** POST /v3/entities/:id/split body; legacy `names[]` stays supported. */
export const entitySplitBodySchema = z
  .strictObject({
    names: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
    splits: z.array(entitySplitSelectionSchema).min(1).max(50).optional(),
    reason: z.string().min(1).max(2000),
    idempotency_key: z.string().min(1).max(128).optional(),
  })
  .refine((value) => value.names !== undefined || value.splits !== undefined, {
    message: "names or splits is required",
    path: ["splits"],
  })
  .refine((value) => value.names === undefined || value.splits === undefined, {
    message: "names and splits are mutually exclusive",
    path: ["splits"],
  });
export type EntitySplitRequest = z.infer<typeof entitySplitBodySchema>;

export const entityOperationTypeSchema = z.enum(["merge", "split", "revert_merge", "revert_split"]);
export type EntityOperationTypeDto = z.infer<typeof entityOperationTypeSchema>;

export const entityOperationStatusSchema = z.enum(["completed", "reverted", "partially_reverted"]);
export type EntityOperationStatusDto = z.infer<typeof entityOperationStatusSchema>;

export const entityOperationRevertStatusSchema = z.enum(["pending", "restored", "conflict"]);
export type EntityOperationRevertStatusDto = z.infer<typeof entityOperationRevertStatusSchema>;

/** History list item; actors and linked operations are public ids only. */
export const entityOperationSummarySchema = z.object({
  public_id: z.string(),
  operation_type: entityOperationTypeSchema,
  status: entityOperationStatusSchema,
  revert_status: entityOperationRevertStatusSchema,
  reason: z.string(),
  actor_type: z.string(),
  actor_public_id: z.string().nullable(),
  created_at: z.string(),
  reverses_operation_public_id: z.string().nullable(),
  reverted_by_operation_public_id: z.string().nullable(),
});
export type EntityOperationSummary = z.infer<typeof entityOperationSummarySchema>;

/** Closed set of change actions written by the operation log (domain ChangeAction). */
export const entityOperationChangeActionSchema = z.enum([
  "merge",
  "create",
  "restore",
  "retarget",
  "deprecate",
  "conflict",
  "migrate",
  "drop",
  "skip",
]);
export type EntityOperationChangeActionDto = z.infer<typeof entityOperationChangeActionSchema>;

/** One object change with its field-level diff; internal ids are stripped. */
const operationDiffEntrySchema = z
  .object({ expected: z.unknown(), actual: z.unknown() })
  .refine((value) => "expected" in value && "actual" in value);

export const entityOperationChangeSchema = z.object({
  target_type: entityOperationTargetTypeSchema,
  target_public_id: z.string(),
  action: entityOperationChangeActionSchema,
  before_version: z.number().int().nullable(),
  after_version: z.number().int().nullable(),
  revert_status: entityOperationRevertStatusSchema,
  revert_result: z.record(z.string(), z.unknown()).nullable(),
  diff: z.record(z.string(), operationDiffEntrySchema),
});
export type EntityOperationChangeDto = z.infer<typeof entityOperationChangeSchema>;

export const entityOperationDetailSchema = entityOperationSummarySchema.extend({
  changes: z.array(entityOperationChangeSchema),
  /** Same snake_case wire shape as the live revert response; never the persisted camelCase snapshot. */
  revert_summary: entityOperationRevertResultSchema.nullable(),
});
export type EntityOperationDetail = z.infer<typeof entityOperationDetailSchema>;

export const entityOperationListSchema = z.object({
  items: z.array(entityOperationSummarySchema),
});
export type EntityOperationList = z.infer<typeof entityOperationListSchema>;