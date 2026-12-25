import type { ChatMode } from "./session.js";

export const CHAT_ROLES = ["user", "assistant", "system"] as const;
export type ChatRole = (typeof CHAT_ROLES)[number];

export const CHAT_MESSAGE_STATUSES = [
  "streaming",
  "completed",
  "aborted",
  "failed",
] as const;
export type ChatMessageStatus = (typeof CHAT_MESSAGE_STATUSES)[number];

/** Citation snapshot; only public ids, no internal keys. */
export interface ChatReference {
  /** Stable id of whatever was cited: a passage or a sheet. */
  refPublicId: string;
  type: string;
  /** Passage sources fill these; sheet sources leave them empty. */
  passagePublicId?: string;
  documentPublicId?: string;
  documentVersionPublicId?: string;
  page: number | null;
  blockId: string;
  headingPath?: string[];
  quote?: string;
}

export interface ChatMessage {
  id: number;
  publicId: string;
  orgId: number;
  sessionId: number;
  role: ChatRole;
  content: string;
  status: ChatMessageStatus;
  mode: ChatMode;
  modelProfileId: number | null;
  references: ChatReference[];
  degraded: string[];
  tokensIn: number;
  tokensOut: number;
  error: string;
  createdAt: Date;
  updatedAt: Date;
}

export const CHAT_RATINGS = ["like", "dislike"] as const;
export type ChatRating = (typeof CHAT_RATINGS)[number];

export interface ChatFeedback {
  id: number;
  publicId: string;
  orgId: number;
  messageId: number;
  userId: number;
  rating: ChatRating;
  comment: string;
  createdAt: Date;
  updatedAt: Date;
}
