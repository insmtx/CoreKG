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

interface ChatReferenceBase {
  /** Stable id of whatever was cited: a passage, QA pair, sheet or graph node. */
  refPublicId: string;
  type: string;
  page: number | null;
  blockId: string;
  quote?: string;
}

export interface PassageChatReference extends ChatReferenceBase {
  kind: "passage";
  passagePublicId: string;
  documentPublicId?: string;
  documentVersionPublicId?: string;
  headingPath?: string[];
}

export interface QaChatReference extends ChatReferenceBase {
  kind: "qa";
  sourceDocumentPublicId?: string | undefined;
  sourceSheetPublicId?: string | undefined;
  sourceRow?: number | undefined;
}

/** Non-document citations: Excel sheets and graph entities/relations/evidence. */
export interface ExternalChatReference extends ChatReferenceBase {
  kind: "external";
}

/** Citation snapshot; only public ids, no internal keys. */
export type ChatReference =
  | PassageChatReference
  | QaChatReference
  | ExternalChatReference;

/** Reads references stored before the explicit `kind` discriminant existed. */
export function normalizeChatReference(raw: unknown): ChatReference {
  const value = raw as {
    kind?: unknown;
    refPublicId: string;
    type: string;
    passagePublicId?: string;
    documentPublicId?: string;
    documentVersionPublicId?: string;
    page: number | null;
    blockId: string;
    headingPath?: string[];
    quote?: string;
    sourceDocumentPublicId?: string;
    sourceSheetPublicId?: string;
    sourceRow?: number;
  };
  if (value.kind === "passage" || value.kind === "qa" || value.kind === "external") {
    return value as ChatReference;
  }
  const base = {
    refPublicId: value.refPublicId,
    type: value.type,
    page: value.page,
    blockId: value.blockId,
    ...(value.quote === undefined ? {} : { quote: value.quote }),
  };
  if (value.type === "qa_pair") {
    return {
      ...base,
      kind: "qa",
      ...(value.sourceDocumentPublicId === undefined
        ? {}
        : { sourceDocumentPublicId: value.sourceDocumentPublicId }),
      ...(value.sourceSheetPublicId === undefined
        ? {}
        : { sourceSheetPublicId: value.sourceSheetPublicId }),
      ...(value.sourceRow === undefined ? {} : { sourceRow: value.sourceRow }),
    };
  }
  if (typeof value.passagePublicId === "string") {
    return {
      ...base,
      kind: "passage",
      passagePublicId: value.passagePublicId,
      ...(value.documentPublicId === undefined
        ? {}
        : { documentPublicId: value.documentPublicId }),
      ...(value.documentVersionPublicId === undefined
        ? {}
        : { documentVersionPublicId: value.documentVersionPublicId }),
      ...(value.headingPath === undefined ? {} : { headingPath: value.headingPath }),
    };
  }
  return { ...base, kind: "external" };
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
