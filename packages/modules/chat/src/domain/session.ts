export const CHAT_MODES = [
  "forest",
  "forest_agent",
  "graph",
  "direct",
  "excel",
  "agent",
] as const;

export type ChatMode = (typeof CHAT_MODES)[number];

export const CHAT_SESSION_STATUSES = ["active", "deleted"] as const;
export type ChatSessionStatus = (typeof CHAT_SESSION_STATUSES)[number];

export interface ChatSession {
  id: number;
  publicId: string;
  orgId: number;
  userId: number;
  namespaceId: number;
  /** Null means the session is ungrouped. */
  projectId: number | null;
  mode: ChatMode;
  title: string;
  status: ChatSessionStatus;
  createdAt: Date;
  updatedAt: Date;
}

export const CHAT_PROJECT_STATUSES = ["active", "deleted"] as const;
export type ChatProjectStatus = (typeof CHAT_PROJECT_STATUSES)[number];

export interface ChatProject {
  id: number;
  publicId: string;
  orgId: number;
  userId: number;
  namespaceId: number;
  name: string;
  status: ChatProjectStatus;
  createdAt: Date;
  updatedAt: Date;
}
