import type { Agent } from "../domain/agent.js";

/**
 * Read-only Agent port exported to other modules (memory, query).
 * Active-only semantics matter for writes/recall: an archived agent must
 * resolve to undefined even though its row stays for history references.
 */
export interface AgentDirectory {
  /** Active agents only; archived agents never resolve here. */
  findByPublicId(orgId: number, publicId: string): Promise<Agent | undefined>;
  /** True for any existing row, active or archived. */
  exists(orgId: number, agentId: number): Promise<boolean>;
  /** Row with any status, for history/audit resolution. */
  get(orgId: number, agentId: number): Promise<Agent | undefined>;
}
