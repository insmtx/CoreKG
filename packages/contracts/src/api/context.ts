import { z } from "zod";

export const contextTaskSchema = z.object({
  type: z.enum(["qa", "after_sales"]),
  subjects: z
    .array(z.object({ type: z.string().min(1), name: z.string().min(1) }))
    .max(20)
    .default([]),
  requirements: z.array(z.literal("passage")).max(1).optional(),
});

/** `POST /v3/context/resolve`; org comes from the credential. */
export const contextResolveSchema = z
  .object({
    namespace_ids: z.array(z.string().min(1)).min(1).max(50).optional(),
    /** @deprecated use namespace_ids */
    space_public_ids: z.array(z.string().min(1)).min(1).max(50).optional(),
    task: contextTaskSchema,
    max_tokens: z.number().int().min(1).max(32000).optional(),
  })
  .refine((value) => value.namespace_ids !== undefined || value.space_public_ids !== undefined, {
    message: "namespace_ids is required",
    path: ["namespace_ids"],
  });

export type ContextResolveRequest = z.infer<typeof contextResolveSchema>;

export interface ContextEvidenceResponse {
  public_id: string;
  type: string;
  page: number | null;
  block_id: string;
}

export interface ContextItemResponse {
  type: "passage";
  ref_public_id: string;
  namespace_id: string;
  /** @deprecated use namespace_id */
  space_public_id: string;
  document_public_id: string;
  document_version_public_id: string;
  content: string;
  score: number;
  evidence: ContextEvidenceResponse[];
}

export interface ContextResolveResponse {
  items: ContextItemResponse[];
  total_tokens: number;
  dropped_items: number;
  degraded: string[];
  trace_id: string;
}
