import { z } from "zod";

/** Binding history change kinds (design §6.1); append-only, never rewritten. */
export const ontologyBindingChangeKindSchema = z.enum([
  "initial",
  "local_change",
  "upgrade",
  "rollback",
]);
export type OntologyBindingChangeKindDto = z.infer<typeof ontologyBindingChangeKindSchema>;

/** One breaking change that blocks an upgrade until the knowledge is fixed. */
export const ontologyUpgradeBlockerSchema = z.object({
  kind: z.enum([
    "missing_required",
    "removed_class",
    "removed_relation",
    "deprecated_class_in_use",
    "rule_violation",
  ]),
  key: z.string(),
  count: z.number().int().nonnegative(),
  sample: z.array(z.string()),
  /** Present for `rule_violation` blockers. */
  rule_id: z.number().int().optional(),
  rule_kind: z.string().optional(),
  object_type: z.enum(["entity", "relation", "fact"]).optional(),
});
export type OntologyUpgradeBlocker = z.infer<typeof ontologyUpgradeBlockerSchema>;

/** Counts + public_id samples of the knowledge an upgrade could impact. */
export const ontologyUpgradeAffectedSchema = z.object({
  entity_count: z.number().int().nonnegative(),
  relation_count: z.number().int().nonnegative(),
  fact_count: z.number().int().nonnegative(),
  event_count: z.number().int().nonnegative(),
  samples: z.object({
    entities: z.array(z.string()),
    relations: z.array(z.string()),
    facts: z.array(z.string()),
    events: z.array(z.string()),
  }),
});
export type OntologyUpgradeAffected = z.infer<typeof ontologyUpgradeAffectedSchema>;

/** A locked member version of the candidate EOV (public identifiers only). */
export const ontologyUpgradeMemberSchema = z.object({
  layer: z.enum(["platform", "industry", "customer"]),
  version: z.number().int().positive(),
  ontology_public_id: z.string(),
});
export type OntologyUpgradeMember = z.infer<typeof ontologyUpgradeMemberSchema>;

/** GET /v3/graphs/:id/ontology-upgrades — candidate + impact report. */
export const ontologyUpgradePreviewResponseSchema = z.object({
  upgrade_available: z.boolean(),
  current_hash: z.string().nullable(),
  candidate_hash: z.string(),
  members: z.array(ontologyUpgradeMemberSchema),
  affected: ontologyUpgradeAffectedSchema,
  blockers: z.array(ontologyUpgradeBlockerSchema),
  blocked: z.boolean(),
});
export type OntologyUpgradePreviewResponse = z.infer<typeof ontologyUpgradePreviewResponseSchema>;

/** POST .../ontology-upgrades/accept body. */
export const ontologyUpgradeAcceptSchema = z.strictObject({
  candidate_hash: z.string().min(1).optional(),
  reason: z.string().max(2000).optional(),
});
export type OntologyUpgradeAcceptRequest = z.infer<typeof ontologyUpgradeAcceptSchema>;

/** POST .../ontology-upgrades/rollback body. */
export const ontologyUpgradeRollbackSchema = z.strictObject({
  target_eov_public_id: z.string().min(1),
  reason: z.string().max(2000).optional(),
});
export type OntologyUpgradeRollbackRequest = z.infer<typeof ontologyUpgradeRollbackSchema>;

/** Accept/rollback result: the bound EOV public id + the change kind. */
export const ontologyBindingChangeResponseSchema = z.object({
  eov_public_id: z.string(),
  change_kind: ontologyBindingChangeKindSchema,
});
export type OntologyBindingChangeResponse = z.infer<typeof ontologyBindingChangeResponseSchema>;
