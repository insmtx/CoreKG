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