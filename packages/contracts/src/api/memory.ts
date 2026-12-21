import { z } from "zod";
import { SENSITIVITY_LEVELS } from "./catalog.js";

export const MEMORY_SCOPES = ["user", "user_agent", "agent", "namespace"] as const;
export const MEMORY_TYPES = ["episodic", "semantic", "procedural", "summary"] as const;
export const MEMORY_STATUSES = ["active", "superseded", "archived", "forgotten"] as const;

export type MemoryScope = (typeof MEMORY_SCOPES)[number];
export type MemoryType = (typeof MEMORY_TYPES)[number];
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

const scopeSchema = z.enum(MEMORY_SCOPES);
const typeSchema = z.enum(MEMORY_TYPES);
const sensitivitySchema = z.enum(SENSITIVITY_LEVELS);
const scoreSchema = z.number().min(0).max(1);
const structuredSchema = z.record(z.string(), z.unknown());

export const memoryCreateSchema = z
  .object({
    scope_type: scopeSchema,
    memory_type: typeSchema,
    content: z.string().min(1).max(20000),
    structured: structuredSchema.optional(),
    importance: scoreSchema.optional(),
    confidence: scoreSchema.optional(),
    sensitivity: sensitivitySchema.optional(),
    provenance: structuredSchema.optional(),
  })
  .strict();

export const memoryRecallSchema = z
  .object({
    query: z.string().min(1).max(2000),
    scopes: z.array(scopeSchema).min(1).optional(),
    /** Public id of the acting agent; required to reach user_agent/agent scopes. */
    agent_id: z.string().min(1).optional(),
    top_k: z.number().int().min(1).max(100).optional(),
  })
  .strict();

/** Public memory row: public id only, never subject/owner numeric ids or content_tsv. */
export const memoryItemResponseSchema = z
  .object({
    id: z.string(),
    scope_type: scopeSchema,
    memory_type: typeSchema,
    content: z.string(),
    structured: structuredSchema,
    importance: scoreSchema,
    confidence: scoreSchema,
    sensitivity: sensitivitySchema,
    provenance: structuredSchema,
    status: z.enum(MEMORY_STATUSES),
    expires_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export const memoryRecallResponseSchema = z.object({
  items: z.array(
    z.object({
      item: memoryItemResponseSchema,
      score: z.number(),
    }),
  ),
  /** False when pgvector or the embedding profile is unavailable and recall ran lexical-only. */
  vector_used: z.boolean(),
  /** Degrade reasons for this call, e.g. "vector_unavailable"; empty when nothing was skipped. */
  degraded: z.array(z.string()),
});

/** Correction writes a new version, so only editable fields are accepted. */
export const memoryCorrectSchema = z
  .object({
    content: z.string().min(1).max(20000).optional(),
    structured: structuredSchema.optional(),
    importance: scoreSchema.optional(),
    confidence: scoreSchema.optional(),
    sensitivity: sensitivitySchema.optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, { message: "at least one field required" });

export const memoryExportResponseSchema = z.object({
  exported_at: z.string(),
  items: z.array(memoryItemResponseSchema),
});

export type MemoryCreateRequest = z.infer<typeof memoryCreateSchema>;
export type MemoryRecallRequest = z.infer<typeof memoryRecallSchema>;
export type MemoryItemResponse = z.infer<typeof memoryItemResponseSchema>;
export type MemoryRecallResponse = z.infer<typeof memoryRecallResponseSchema>;
export type MemoryCorrectRequest = z.infer<typeof memoryCorrectSchema>;
export type MemoryExportResponse = z.infer<typeof memoryExportResponseSchema>;
