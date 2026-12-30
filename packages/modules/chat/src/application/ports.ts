import type { Id } from "@corekg/shared";
import type {
  ChatFeedback,
  ChatMessage,
  ChatMessageStatus,
  ChatRating,
  ChatReference,
  ChatRole,
} from "../domain/message.js";
import type {
  ChatMode,
  ChatProject,
  ChatSession,
  ChatSessionStatus,
} from "../domain/session.js";

export interface NewSession {
  orgId: Id;
  userId: Id;
  namespaceId: Id;
  mode: ChatMode;
  title: string;
  projectId?: Id | null;
}

export interface SessionPatch {
  title?: string;
  status?: ChatSessionStatus;
  projectId?: Id | null;
}

export interface NewProject {
  orgId: Id;
  userId: Id;
  namespaceId: Id;
  name: string;
}

export interface ChatProjectRepository {
  createProject(input: NewProject): Promise<ChatProject>;
  findProjectByPublicId(
    orgId: Id,
    userId: Id,
    publicId: string,
  ): Promise<ChatProject | undefined>;
  listProjects(orgId: Id, userId: Id): Promise<ChatProject[]>;
  renameProject(
    orgId: Id,
    userId: Id,
    projectId: Id,
    name: string,
  ): Promise<boolean>;
  /** Soft-deletes the project; moves its sessions to ungrouped or deletes them. */
  deleteProject(
    orgId: Id,
    userId: Id,
    projectId: Id,
    moveToFree: boolean,
  ): Promise<boolean>;
}

export interface ChatSessionRepository {
  createSession(input: NewSession): Promise<ChatSession>;
  findSession(orgId: Id, sessionId: Id): Promise<ChatSession | undefined>;
  findSessionByPublicId(orgId: Id, publicId: string): Promise<ChatSession | undefined>;
  /** Includes soft-deleted rows so DELETE can stay idempotent and still 404 others. */
  findByPublicIdIncludingDeleted(
    orgId: Id,
    publicId: string,
  ): Promise<ChatSession | undefined>;
  listSessions(input: {
    orgId: Id;
    userId: Id;
    /** Undefined lists every project; null lists ungrouped sessions only. */
    projectId?: Id | null;
    namespaceId?: Id;
    mode?: ChatMode;
    beforeId?: Id;
    limit: number;
  }): Promise<ChatSession[]>;
  updateSession(
    orgId: Id,
    userId: Id,
    sessionId: Id,
    patch: SessionPatch,
  ): Promise<boolean>;
}

export interface NewMessage {
  orgId: Id;
  sessionId: Id;
  role: ChatRole;
  content: string;
  status: ChatMessageStatus;
  mode: ChatMode;
  modelProfileId?: Id | null;
  references?: ChatReference[];
  degraded?: string[];
  tokensIn?: number;
  tokensOut?: number;
  error?: string;
}

export interface MessagePatch {
  content?: string;
  status?: ChatMessageStatus;
  references?: ChatReference[];
  degraded?: string[];
  tokensIn?: number;
  tokensOut?: number;
  error?: string;
  modelProfileId?: Id | null;
}

export interface ChatMessageRepository {
  appendMessage(input: NewMessage): Promise<ChatMessage>;
  updateMessage(orgId: Id, messageId: Id, patch: MessagePatch): Promise<boolean>;
  findMessage(orgId: Id, messageId: Id): Promise<ChatMessage | undefined>;
  findMessageByPublicId(orgId: Id, publicId: string): Promise<ChatMessage | undefined>;
  listMessages(input: {
    orgId: Id;
    sessionId: Id;
    beforeId?: Id;
    limit: number;
  }): Promise<ChatMessage[]>;
}

export interface ChatFeedbackRepository {
  upsertFeedback(input: {
    orgId: Id;
    messageId: Id;
    userId: Id;
    rating: ChatRating;
    comment?: string;
  }): Promise<ChatFeedback>;
}

export interface ChatFavoriteRepository {
  addFavorite(input: { orgId: Id; messageId: Id; userId: Id }): Promise<boolean>;
  removeFavorite(input: { orgId: Id; messageId: Id; userId: Id }): Promise<boolean>;
  listFavorites(input: { orgId: Id; userId: Id; limit: number }): Promise<ChatMessage[]>;
}

export interface ChatRepository
  extends ChatSessionRepository,
    ChatProjectRepository,
    ChatMessageRepository,
    ChatFeedbackRepository,
    ChatFavoriteRepository {}

export interface PromptMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolChatResult {
  content: string;
  toolCalls: ToolCall[];
  tokensIn: number;
  tokensOut: number;
}

/** Structural slice of `@corekg/model-gateway`; the backend injects the real one. */
export interface ChatModelPort {
  chat(input: {
    orgId: Id;
    scene: "qa";
    messages: PromptMessage[];
    temperature?: number;
    maxTokens?: number;
  }): Promise<{ content: string; tokensIn: number; tokensOut: number }>;

  chatStream(input: {
    orgId: Id;
    scene: "qa";
    messages: PromptMessage[];
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
  }): AsyncGenerator<{ delta: string; tokensOut: number | null }>;

  chatTools?(input: {
    orgId: Id;
    scene: "qa";
    systemPrompt: string;
    messages: ToolChatMessage[];
    tools: ToolSpec[];
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
  }): Promise<ToolChatResult>;
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebFetchResult {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

/** Structural web capability adapter; the backend injects the real one. */
export interface AgentWebToolsPort {
  search(input: {
    query: string;
    config: unknown;
    signal?: AbortSignal;
  }): Promise<{ results: WebSearchResultItem[] }>;

  fetch(input: {
    url: string;
    config: unknown;
    signal?: AbortSignal;
  }): Promise<WebFetchResult>;
}

/** Active namespace-plugin config lookup; missing rows fall back to manifest defaults. */
export interface AgentPluginConfigPort {
  findActive(input: {
    orgId: Id;
    namespaceId: Id;
    pluginKey: string;
  }): Promise<{ config: unknown } | undefined>;
}

export interface ContextEvidenceItem {
  publicId: string;
  type: string;
  page: number | null;
  blockId: string;
}

export interface PassageContextItem {
  kind: "passage";
  passagePublicId: string;
  namespaceId: Id;
  documentPublicId: string;
  documentVersionPublicId: string;
  content: string;
  contentType?: string;
  headingPath?: string[];
  evidence: ContextEvidenceItem[];
}

export interface QaContextItem {
  kind: "qa";
  qaPublicId: string;
  namespaceId: Id;
  question: string;
  content: string;
  sourceDocumentPublicId?: string | undefined;
  sourceSheetPublicId?: string | undefined;
  sourceRow?: number | undefined;
}

export type ContextItem = PassageContextItem | QaContextItem;

/** Structural slice of `@corekg/context`; keeps chat off the Excel surface. */
export interface ContextPort {
  resolve(input: {
    orgId: Id;
    namespaceId: Id;
    subject: { type: "user" | "api_key"; id: Id };
    task: {
      type: "qa" | "after_sales";
      subjects: Array<{ type: string; name: string }>;
    };
    maxTokens?: number;
    topK?: number;
  }): Promise<{
    degraded: string[];
    items: ContextItem[];
  }>;
}

/** Structural slice of the semantic graph query port; keeps chat off semantic internals. */
export interface GraphChatNode {
  publicId: string;
  name: string;
  className: string;
  properties: Record<string, unknown>;
}

export interface GraphChatRelation {
  publicId: string;
  type: string;
  subjectPublicId: string;
  objectPublicId: string;
  subjectName: string;
  objectName: string;
}

export interface GraphChatEvidence {
  publicId: string;
  content: string;
  page: number | null;
  targetType: "entity" | "relation" | "fact" | "event";
}

export interface GraphChatBundle {
  graphPublicId: string;
  graphName: string;
  nodes: GraphChatNode[];
  relations: GraphChatRelation[];
  evidence: GraphChatEvidence[];
}

export interface GraphChatPort {
  collect(input: {
    orgId: Id;
    namespaceId: Id;
    subject: { type: "user" | "api_key"; id: Id };
    question: string;
  }): Promise<GraphChatBundle[]>;
}
