import { z } from "zod";

export const lexiconCreateSchema = z.object({
  word: z.string().min(1).max(64),
  child_words: z.array(z.string().min(1).max(64)).max(10).optional(),
  description: z.string().max(255).optional(),
  namespace_id: z.string().min(1),
});

export const lexiconUpdateSchema = lexiconCreateSchema;

export const lexiconImportPreviewSchema = z.object({
  namespace_id: z.string().min(1),
  text: z.string().trim().min(1).max(20_000),
});

export const lexiconBulkCreateSchema = z.object({
  namespace_id: z.string().min(1),
  items: z.array(lexiconCreateSchema.omit({ namespace_id: true })).min(1).max(200),
});

export const lexiconTermImportPreviewSchema = z.object({
  namespace_id: z.string().min(1),
  text: z.string().trim().min(1).max(20_000),
});

export const lexiconTermBulkCreateSchema = z.object({
  namespace_id: z.string().min(1),
  items: z
    .array(
      z.object({
        word: z.string().min(1).max(64),
        description: z.string().trim().min(1).max(255),
      }),
    )
    .min(1)
    .max(200),
});

export type LexiconCreateRequest = z.infer<typeof lexiconCreateSchema>;
export type LexiconUpdateRequest = z.infer<typeof lexiconUpdateSchema>;
export type LexiconBulkCreateRequest = z.infer<typeof lexiconBulkCreateSchema>;

export interface LexiconImportPreviewItem {
  word: string;
  child_words: string[];
  status: "ready" | "duplicate" | "invalid";
  reason?: string;
}

export interface LexiconImportPreviewResponse {
  items: LexiconImportPreviewItem[];
  total: number;
}

export interface LexiconTermImportPreviewItem {
  word: string;
  description: string;
  status: "ready" | "duplicate" | "invalid";
  reason?: string;
}

export interface LexiconTermImportPreviewResponse {
  items: LexiconTermImportPreviewItem[];
  total: number;
}

export interface LexiconBulkCreateResponse {
  created: number;
}

export interface LexiconChildResponse {
  id: string;
  word: string;
}

export interface LexiconEntryResponse {
  id: string;
  word: string;
  description: string;
  children: LexiconChildResponse[];
  namespace_id: string;
  created_at: string;
  updated_at: string;
}

export interface LexiconListResponse {
  items: LexiconEntryResponse[];
  total: number;
}
