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
export const contextResolveSchema = z.object({
  namespace_id: z.string().min(1),
  task: contextTaskSchema,
  max_tokens: z.number().int().min(1).max(32000).optional(),
});

export type ContextResolveRequest = z.infer<typeof contextResolveSchema>;

export interface ContextEvidenceResponse {
  public_id: string;
  type: string;
  page: number | null;
  block_id: string;
}

export interface ContextPassageItemResponse {
  type: "passage";
  ref_public_id: string;
  namespace_id: string;
  document_public_id: string;
  document_version_public_id: string;
  content: string;
  score: number;
  evidence: ContextEvidenceResponse[];
}

export interface ContextQaItemResponse {
  type: "qa";
  ref_public_id: string;
  namespace_id: string;
  question: string;
  content: string;
  source_document_public_id?: string;
  source_sheet_public_id?: string;
  source_row?: number;
  score: number;
}

export type ContextItemResponse = ContextPassageItemResponse | ContextQaItemResponse;

export interface ContextResolveResponse {
  items: ContextItemResponse[];
  total_tokens: number;
  dropped_items: number;
  degraded: string[];
  trace_id: string;
}
