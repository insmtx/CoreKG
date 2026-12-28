import type { NamespacePluginGate } from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import type { GraphSearchPort } from "@corekg/semantic";
import type { GraphRetrieverInput, GraphRetrieverPort, GraphRetrieverResult } from "./ports.js";

export interface GraphRetrieverDeps {
  port: GraphSearchPort;
  /** Shared with the graph search port so issued contexts verify against one authority. */
  authority: GraphReadContextAuthority;
  gate: NamespacePluginGate;
}

/**
 * Adapts the semantic graph search port into retrieval's best-effort graph
 * recall. The branded read context is issued per query from the shared
 * authority; ACL and live filters are pushed down by the port itself. Any
 * gate, authorization or search failure degrades to `unavailable` instead of
 * failing the document retrieval.
 */
export class GraphRetriever implements GraphRetrieverPort {
  constructor(private readonly deps: GraphRetrieverDeps) {}

  async search(input: GraphRetrieverInput): Promise<GraphRetrieverResult> {
    try {
      if (!(await this.deps.gate.isEnabled(input.namespaceId, "semantic.graph"))) {
        return { skipped: true };
      }
      // api-key callers are authorised as the key itself; no user id is needed.
      const caller =
        input.aclSubject.type === "api_key"
          ? { orgId: input.orgId, userId: 0, uinId: 0, employeeId: 0, apiKeyId: input.aclSubject.id }
          : { orgId: input.orgId, userId: input.aclSubject.id, uinId: 0, employeeId: 0 };
      const ctx = await this.deps.authority.issue({
        caller,
        namespaceId: input.namespaceId,
        resourceTypes: ["space", "entity", "relation", "fact", "document", "passage", "evidence"],
      });
      const result = await this.deps.port.search(
        {
          query: input.query,
          mode: "hybrid",
          kinds: input.kinds ?? ["entity", "relation", "fact", "event"],
          limit: input.limit,
        },
        ctx,
      );
      return { hits: result.hits, degraded: result.degraded };
    } catch {
      return { unavailable: true };
    }
  }
}