import { z } from "zod";

export const lexiconCreateSchema = z.object({
  word: z.string().min(1).max(64),
  child_words: z.array(z.string().min(1).max(64)).max(10).optional(),
  description: z.string().max(255).optional(),
  namespace_id: z.string().min(1).optional(),
});

export const lexiconUpdateSchema = lexiconCreateSchema;

export type LexiconCreateRequest = z.infer<typeof lexiconCreateSchema>;
export type LexiconUpdateRequest = z.infer<typeof lexiconUpdateSchema>;

export interface LexiconChildResponse {
  id: string;
  word: string;
}

export interface LexiconEntryResponse {
  id: string;
  word: string;
  description: string;
  children: LexiconChildResponse[];
  namespace_id?: string;
  created_at: string;
  updated_at: string;
}

export interface LexiconListResponse {
  items: LexiconEntryResponse[];
  total: number;
}
