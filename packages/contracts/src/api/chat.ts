import { z } from "zod";

export const chatModeSchema = z.enum([
  "forest",
  "forest_agent",
  "graph",
  "direct",
  "excel",
  "agent",
]);

export const chatSessionListQuerySchema = z.object({
  cursor: z.string().optional(),
  limit: z.string().optional(),
  project_id: z.string().optional(),
  namespace_id: z.string().optional(),
  mode: chatModeSchema.optional(),
});

export const chatSessionCreateSchema = z.object({
  namespace_id: z.string().min(1),
  mode: chatModeSchema.optional(),
  title: z.string().max(255).optional(),
  project_public_id: z.string().min(1).optional(),
});

export const chatAskSchema = z.object({
  question: z.string().min(1).max(8000),
  mode: chatModeSchema.optional(),
  stream: z.boolean().optional(),
  sheet_public_ids: z.array(z.string().min(1)).max(20).optional(),
});

export type ChatSessionCreateRequest = z.infer<typeof chatSessionCreateSchema>;
export type ChatAskRequest = z.infer<typeof chatAskSchema>;

interface ChatReferenceResponseBase {
  ref_public_id: string;
  type: string;
  page: number | null;
  block_id: string;
  quote?: string;
}

export interface ChatPassageReferenceResponse extends ChatReferenceResponseBase {
  kind: "passage";
  passage_public_id: string;
  document_public_id?: string;
  document_version_public_id?: string;
  heading_path?: string[];
}

export interface ChatQaReferenceResponse extends ChatReferenceResponseBase {
  kind: "qa";
  source_document_public_id?: string;
  source_sheet_public_id?: string;
  source_row?: number;
}

/** Excel sheets and graph citations without a passage/document location. */
export interface ChatExternalReferenceResponse extends ChatReferenceResponseBase {
  kind: "external";
}

/** Only public ids cross the API boundary. */
export type ChatReferenceResponse =
  | ChatPassageReferenceResponse
  | ChatQaReferenceResponse
  | ChatExternalReferenceResponse;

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
  namespace_id: string;
  mode: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export const chatSessionMoveSchema = z.object({
  project_public_id: z.string().min(1).nullable(),
});

export interface ChatProjectResponse {
  public_id: string;
  name: string;
  namespace_id: string;
  created_at: string;
  updated_at: string;
}

export interface ChatProjectListResponse {
  items: ChatProjectResponse[];
}

export const chatProjectCreateSchema = z.object({
  name: z.string().min(1).max(255),
  namespace_id: z.string().min(1),
});

export const chatProjectPatchSchema = z.object({
  name: z.string().min(1).max(255),
});

export interface ChatAskResponse {
  user_message: ChatMessageResponse;
  message: ChatMessageResponse;
  references: ChatReferenceResponse[];
  degraded: string[];
  usage: { in: number; out: number };
  trace_id: string;
}

export const chatCompletionSchema = z.object({
  model: z.string().min(1).max(64).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.string(),
      }),
    )
    .min(1)
    .max(200),
  stream: z.boolean().optional(),
  namespace_id: z.string().min(1).optional(),
  mode: chatModeSchema.optional(),
  sheet_public_ids: z.array(z.string().min(1)).max(20).optional(),
});

export type ChatCompletionRequest = z.infer<typeof chatCompletionSchema>;

export interface ChatCompletionResponse {
  id: string;
  object: "chat.completion";
  model: string;
  choices: Array<{
    index: number;
    message: { role: "assistant"; content: string };
    finish_reason: "stop";
  }>;
  references: ChatReferenceResponse[];
  degraded: string[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  trace_id: string;
}

export const chatSessionPatchSchema = z.object({
  title: z.string().min(1).max(255),
});

export const chatFeedbackSchema = z.object({
  rating: z.enum(["like", "dislike"]),
  comment: z.string().max(2000).optional(),
});

export type ChatSessionPatchRequest = z.infer<typeof chatSessionPatchSchema>;
export type ChatFeedbackRequest = z.infer<typeof chatFeedbackSchema>;

export interface ChatSessionListResponse {
  items: ChatSessionResponse[];
  next_cursor: string | null;
}

export interface ChatMessageListResponse {
  items: ChatMessageResponse[];
  next_cursor: string | null;
}

export interface ChatFeedbackResponse {
  public_id: string;
  message_public_id: string;
  rating: "like" | "dislike";
  comment: string;
}

export interface ChatFavoriteListResponse {
  items: ChatMessageResponse[];
}
