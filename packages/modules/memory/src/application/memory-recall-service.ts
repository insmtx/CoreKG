import {
  AppError,
  withTransaction,
  writeAuditLog,
  type Db,
} from "@corekg/framework";
import type { AgentDirectory } from "@corekg/chat";
import type {
  AuthorizerPrincipal,
  PermissionService,
  SensitivityGate,
  SensitivityLevel,
} from "@corekg/permission";
import type { MemoryItem, MemoryScopeType } from "../domain/memory.js";
import type {
  MemoryActor,
  MemoryExportFilter,
  MemoryExportResult,
  MemoryListFilter,
  MemoryNamespaceAccess,
  MemoryRecallOutcome,
  MemoryRecallPort,
  MemoryRecallQuery,
  MemoryScopeIdentity,
  MemorySearchPort,
  MemorySearchScope,
  MemoryVectorCandidate,
  MemoryVectorRecallPort,
} from "./ports.js";

const FORBIDDEN = (reason: string): AppError => new AppError("permission_denied", 403, reason);
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export const DEFAULT_RECALL_TOP_K = 10;
export const MAX_RECALL_TOP_K = 100;
const DEGRADED_VECTOR = "vector_unavailable";
/** Recency half-life: an item loses half its rank weight every 90 idle days. */
const RECENCY_HALF_LIFE_DAYS = 90;
// shortcut: export caps at one page; stream in batches if orgs exceed it.
const EXPORT_LIMIT = 1000;

export interface MemoryRecallServiceDeps {
  db: Db;
  search: MemorySearchPort;
  namespaceAccess: MemoryNamespaceAccess;
  sensitivity: SensitivityGate;
  /** Cross-namespace reads need it; without it only the routed namespace is queried. */
  permission?: PermissionService;
  agentDirectory?: AgentDirectory;
  /** Injected by Task 7; absent means lexical-only with a degraded marker. */
  vector?: MemoryVectorRecallPort;
  now?: () => Date;
}

/** Rebuilds the authorizer principal from the memory actor (route guard parity). */
export function memoryPrincipal(actor: MemoryActor): AuthorizerPrincipal {
  return {
    kind: actor.apiKeyId === undefined ? "user" : "api_key",
    userId: actor.userId,
    orgId: actor.orgId,
    ...(actor.apiKeyId === undefined ? {} : { apiKeyId: actor.apiKeyId }),
    ...(actor.sysRole === undefined ? {} : { sysRole: actor.sysRole }),
  };
}

const dedupe = (types: readonly MemoryScopeType[]): MemoryScopeType[] => [...new Set(types)];

/**
 * Read side of memory (design §10.3): permission-pushed recall with lexical +
 * optional vector blending, plus list and export used by the API routes.
 */
export class MemoryRecallService implements MemoryRecallPort {
  private readonly search: MemorySearchPort;
  private readonly clock: () => Date;

  constructor(private readonly deps: MemoryRecallServiceDeps) {
    this.search = deps.search;
    this.clock = deps.now ?? (() => new Date());
  }

  async recall(actor: MemoryActor, input: MemoryRecallQuery): Promise<MemoryRecallOutcome> {
    if (input.query.length === 0) throw INVALID("query is required");
    const topK = Math.min(Math.max(input.topK ?? DEFAULT_RECALL_TOP_K, 1), MAX_RECALL_TOP_K);
    const { types, agentId } = await this.resolveScopeTypes(actor, input.scopes, input.agentId);
    const scopes = await this.readScopes(actor, types, agentId);
    const degraded: string[] = [];
    const merged = new Map<number, { item: MemoryItem; relevance: number }>();
    const lexical = await this.search.recall(this.deps.db, {
      orgId: actor.orgId,
      scopes,
      query: input.query,
      limit: topK,
    });
    for (const entry of lexical) {
      merged.set(entry.item.id, { item: entry.item, relevance: entry.score });
    }
    let vectorUsed = false;
    if (this.deps.vector === undefined) {
      degraded.push(DEGRADED_VECTOR);
    } else {
      try {
        const candidates = await this.deps.vector.candidates({
          orgId: actor.orgId,
          query: input.query,
          limit: topK,
        });
        if (candidates === null) {
          degraded.push(DEGRADED_VECTOR);
        } else {
          vectorUsed = true;
          await this.mergeVectorCandidates(actor, scopes, candidates, merged);
        }
      } catch (error) {
        if (error instanceof AppError && error.status < 500) throw error;
        degraded.push(DEGRADED_VECTOR);
      }
    }
    const rank = new Map(types.map((scopeType, index) => [scopeType, index]));
    const now = this.clock();
    // score = relevance × importance × confidence × recency × access, where
    // relevance = max(lexical ts_rank/trigram, vector cosine), recency =
    // 0.5^(age_days/90) from updated_at, access = 1 + ln(1 + access_count).
    // Ties break by the queried scope order (design §10.1 priority), then newer id.
    const ranked = [...merged.values()]
      .map(({ item, relevance }) => ({
        item,
        score:
          relevance *
          item.importance *
          item.confidence *
          Math.pow(0.5, Math.max(0, now.getTime() - item.updatedAt.getTime()) / (86_400_000 * RECENCY_HALF_LIFE_DAYS)) *
          (1 + Math.log(1 + item.accessCount)),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          (rank.get(a.item.scopeType) ?? 0) - (rank.get(b.item.scopeType) ?? 0) ||
          b.item.id - a.item.id,
      )
      .slice(0, topK);
    await this.search.touch(this.deps.db, actor.orgId, ranked.map((entry) => entry.item.id));
    return { items: ranked, vectorUsed, degraded };
  }

  private async mergeVectorCandidates(
    actor: MemoryActor,
    scopes: MemorySearchScope[],
    candidates: MemoryVectorCandidate[],
    merged: Map<number, { item: MemoryItem; relevance: number }>,
  ): Promise<void> {
    if (candidates.length === 0) return;
    const similarity = new Map(candidates.map((c) => [c.memoryId, c.similarity]));
    // Vector ids are untrusted until rejoined against the scoped SQL view.
    const rows = await this.search.fetchByIds(this.deps.db, {
      orgId: actor.orgId,
      memoryIds: [...similarity.keys()],
      scopes,
    });
    for (const item of rows) {
      const score = similarity.get(item.id) ?? 0;
      const existing = merged.get(item.id);
      if (existing === undefined) merged.set(item.id, { item, relevance: score });
      else existing.relevance = Math.max(existing.relevance, score);
    }
  }

  async list(actor: MemoryActor, filter: MemoryListFilter): Promise<MemoryItem[]> {
    const { types, agentId } = await this.resolveScopeTypes(
      actor,
      filter.scopeType === undefined ? undefined : [filter.scopeType],
    );
    const scopes = await this.readScopes(actor, types, agentId);
    return this.search.list(this.deps.db, {
      orgId: actor.orgId,
      scopes,
      limit: filter.limit,
      offset: filter.offset,
      ...(filter.memoryType === undefined ? {} : { memoryTypes: [filter.memoryType] }),
    });
  }

  async export(actor: MemoryActor, filter: MemoryExportFilter): Promise<MemoryExportResult> {
    const { types, agentId } = await this.resolveScopeTypes(
      actor,
      filter.scopeType === undefined ? undefined : [filter.scopeType],
    );
    const scopes = await this.readScopes(actor, types, agentId);
    const items = await this.search.list(this.deps.db, {
      orgId: actor.orgId,
      scopes,
      limit: EXPORT_LIMIT,
      offset: 0,
      ...(filter.memoryType === undefined ? {} : { memoryTypes: [filter.memoryType] }),
    });
    // Metadata-only audit: count and filters, never content or item ids.
    await withTransaction(this.deps.db, (trx) =>
      writeAuditLog(trx, {
        orgId: actor.orgId,
        namespaceId: actor.namespaceId,
        actorId: actor.userId,
        action: "memory.exported",
        resourceType: "memory_item",
        after: {
          count: items.length,
          scope_type: filter.scopeType ?? "all",
          memory_type: filter.memoryType ?? "all",
        },
      }),
    );
    return { exportedAt: this.clock().toISOString(), items };
  }

  /** Design §10.1: any read first requires the routed namespace. */
  private async requireNamespace(actor: MemoryActor): Promise<void> {
    if (!(await this.deps.namespaceAccess.require({ actor, action: "read" }))) {
      throw FORBIDDEN("namespace_denied");
    }
  }

  /**
   * Explicit scope lists are strict (agent scopes demand an active agent);
   * defaults degrade to user + namespace when no active agent exists.
   */
  private async resolveScopeTypes(
    actor: MemoryActor,
    requested: MemoryScopeType[] | undefined,
    inputAgentId?: number,
  ): Promise<{ types: MemoryScopeType[]; agentId: number | undefined }> {
    if (requested !== undefined) {
      const types = dedupe(requested);
      const needsAgent = types.includes("user_agent") || types.includes("agent");
      return {
        types,
        agentId: needsAgent ? await this.requireActiveAgent(actor, inputAgentId) : undefined,
      };
    }
    const agentId = await this.activeAgentId(actor, inputAgentId);
    return {
      types:
        agentId === undefined
          ? ["user", "namespace"]
          : ["user_agent", "user", "agent", "namespace"],
      agentId,
    };
  }

  private async activeAgentId(actor: MemoryActor, inputAgentId?: number): Promise<number | undefined> {
    const agentId = inputAgentId ?? actor.agentId;
    if (agentId === undefined || this.deps.agentDirectory === undefined) return undefined;
    const agent = await this.deps.agentDirectory.get(actor.orgId, agentId);
    return agent?.status === "active" ? agentId : undefined;
  }

  private async requireActiveAgent(actor: MemoryActor, inputAgentId?: number): Promise<number> {
    const agentId = inputAgentId ?? actor.agentId;
    if (agentId === undefined) throw FORBIDDEN("agent_context_required");
    if (this.deps.agentDirectory === undefined) throw FORBIDDEN("agent_directory_unavailable");
    const agent = await this.deps.agentDirectory.get(actor.orgId, agentId);
    if (agent === undefined || agent.status !== "active") throw FORBIDDEN("agent_not_active");
    return agentId;
  }

  /** Builds the SQL scope identities with per-namespace sensitivity pushdown. */
  private async readScopes(
    actor: MemoryActor,
    types: MemoryScopeType[],
    agentId: number | undefined,
  ): Promise<MemorySearchScope[]> {
    await this.requireNamespace(actor);
    const principal = memoryPrincipal(actor);
    const out: MemorySearchScope[] = [];
    const personal = types.filter((scopeType) => scopeType !== "namespace");
    if (personal.length > 0) {
      // Personal rows live at namespace_id=0; visibility follows the routed ns.
      const levels = await this.readLevels(principal, actor.namespaceId);
      if (levels === null) throw FORBIDDEN("namespace_denied");
      for (const scopeType of personal) {
        let scope: MemoryScopeIdentity;
        if (scopeType === "user") {
          scope = { scopeType, subjectUserId: actor.userId, subjectAgentId: null, namespaceId: 0 };
        } else {
          if (agentId === undefined) throw FORBIDDEN("agent_context_required");
          scope =
            scopeType === "user_agent"
              ? { scopeType, subjectUserId: actor.userId, subjectAgentId: agentId, namespaceId: 0 }
              : { scopeType, subjectUserId: null, subjectAgentId: agentId, namespaceId: 0 };
        }
        out.push({ scope, sensitivityLevels: levels });
      }
    }
    if (types.includes("namespace")) {
      for (const namespaceId of await this.readableNamespaces(actor, principal)) {
        const levels = await this.readLevels(principal, namespaceId);
        if (levels === null) continue; // unreadable between permission and gate: fail closed
        out.push({
          scope: { scopeType: "namespace", subjectUserId: null, subjectAgentId: null, namespaceId },
          sensitivityLevels: levels,
        });
      }
    }
    return out;
  }

  private async readLevels(
    principal: AuthorizerPrincipal,
    namespaceId: number,
  ): Promise<SensitivityLevel[] | null> {
    try {
      const scope = await this.deps.sensitivity.readScope({ principal, namespaceId, action: "read" });
      // shortcut: SensitivityGate restrictedAllowIds are file-resource ids and
      // memory rows have no allow-list resource, so restricted stays sys_admin-only.
      return scope.levels;
    } catch (error) {
      if (error instanceof AppError && error.code === "permission_denied") return null;
      throw error;
    }
  }

  private async readableNamespaces(actor: MemoryActor, principal: AuthorizerPrincipal): Promise<number[]> {
    if (this.deps.permission === undefined) return [actor.namespaceId];
    const subjectId = principal.kind === "api_key" ? (principal.apiKeyId ?? 0) : principal.userId;
    const ids = await this.deps.permission.readableNamespaceIds({
      orgId: actor.orgId,
      subjectType: principal.kind,
      subjectId,
      action: "read",
    });
    return ids.includes(actor.namespaceId) ? ids : [...ids, actor.namespaceId];
  }
}
