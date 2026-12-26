import { z } from "zod";

export type KnowledgeStatusDto =
  | "proposed"
  | "reviewing"
  | "verified"
  | "published"
  | "rejected"
  | "conflicted"
  | "deprecated";

export interface EntityResponse {
  public_id: string;
  class: string;
  name: string;
  properties: Record<string, unknown>;
  visibility: "space" | "restricted";
  status: KnowledgeStatusDto;
  confidence: number | null;
  merged_into: string | null;
  version: number;
}

export interface EntityListResponse {
  items: EntityResponse[];
  nextCursor: string | null;
}

export interface EntityListQuery {
  namespace_id: string;
  q?: string;
  cursor?: string;
  limit?: number;
}

/** Alias provenance (design §6.2): manual edits, extraction, merge migration. */
export const entityAliasSourceSchema = z.enum(["manual", "extraction", "merge"]);
export type EntityAliasSourceDto = z.infer<typeof entityAliasSourceSchema>;

export const entityAliasSchema = z.object({
  public_id: z.string(),
  alias: z.string(),
  source: entityAliasSourceSchema,
  created_at: z.string(),
});
export type EntityAliasResponse = z.infer<typeof entityAliasSchema>;

export const entityAliasListSchema = z.object({
  items: z.array(entityAliasSchema),
});
export type EntityAliasListResponse = z.infer<typeof entityAliasListSchema>;

export const createEntityAliasBodySchema = z.strictObject({
  alias: z.string().min(1).max(200),
  source: entityAliasSourceSchema.optional(),
});
export type CreateEntityAliasRequest = z.infer<typeof createEntityAliasBodySchema>;

/** aliases[] carried by POST /v3/entities and node PATCH bodies. */
export const entityAliasesInputSchema = z.array(z.string().min(1).max(200)).max(200);
