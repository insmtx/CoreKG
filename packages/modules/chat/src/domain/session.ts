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
  spaceIds: number[];
  mode: ChatMode;
  title: string;
  status: ChatSessionStatus;
  createdAt: Date;
  updatedAt: Date;
}
