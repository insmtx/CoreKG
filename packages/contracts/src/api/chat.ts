import { z } from "zod";

export const chatModeSchema = z.enum([
  "forest",
  "forest_agent",
  "graph",
  "direct",
  "excel",
  "agent",
]);

export const chatSessionCreateSchema = z.object({
  space_public_ids: z.array(z.string().min(1)).min(1).max(50),
  mode: chatModeSchema.optional(),
  title: z.string().max(255).optional(),
});

export const chatAskSchema = z.object({
  question: z.string().min(1).max(8000),
  mode: chatModeSchema.optional(),
  stream: z.boolean().optional(),
  sheet_public_ids: z.array(z.string().min(1)).max(20).optional(),
});

export type ChatSessionCreateRequest = z.infer<typeof chatSessionCreateSchema>;
export type ChatAskRequest = z.infer<typeof chatAskSchema>;

/** Only public ids cross the API boundary. */
export interface ChatReferenceResponse {
  ref_public_id: string;
  type: string;
  passage_public_id?: string;
  document_public_id?: string;
  document_version_public_id?: string;
  page: number | null;
  block_id: string;
}

export interface ChatMessageResponse {
  public_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  status: "streaming" | "completed" | "aborted" | "failed";
  mode: string;
  references: ChatReferenceResponse[];
  degraded: string[];
  tokens_in: number;
  tokens_out: number;
  error: string;
  created_at: string;
}

export interface ChatSessionResponse {
  public_id: string;
  space_public_ids: string[];
  mode: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ChatAskResponse {
  user_message: ChatMessageResponse;
  message: ChatMessageResponse;
  references: ChatReferenceResponse[];
  degraded: string[];
  usage: { in: number; out: number };
  trace_id: string;
}
