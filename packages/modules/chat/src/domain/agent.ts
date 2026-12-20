export type AgentStatus = "active" | "archived";

/** First-class org-level Agent resource (design §6.3); not a login principal. */
export interface Agent {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  name: string;
  description: string | null;
  config: Record<string, unknown>;
  status: AgentStatus;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}
