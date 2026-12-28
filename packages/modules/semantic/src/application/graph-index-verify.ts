import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { GRAPH_INDEX_QUEUE, type GraphIndexEnqueuer } from "./graph-index-enqueuer.js";
import type { GraphIndexEmbeddingSource } from "./graph-index-service.js";
import { loadTargetSnapshot, type GraphTargetRepositories } from "./graph-index-targets.js";
import { GRAPH_SEARCH_KINDS, type GraphSearchKind, type GraphSearchRepository } from "./graph-search-port.js";

export const GRAPH_INDEX_VERIFY_JOB_TYPE = "graph.index.verify";
export const GRAPH_INDEX_VERIFY_QUEUE = GRAPH_INDEX_QUEUE;

const DEFAULT_BATCH = 200;
/** shortcut: rebuild scans at most 10k targets total across all kinds; paginate when graphs outgrow it. */
const REBUILD_CAP = 10_000;

export interface GraphIndexVerifySummary {
  scanned: number;
  ok: number;
  stale: number;
  missing: number;
  orphan: number;
  repaired: number;
  nextCursor: string | null;
}

interface Scope {
  orgId: Id;
  namespaceId: Id;
}

interface ParsedCursor {
  orgId?: number;
  namespaceId?: number;
  kindIndex: number;
  afterId: number;
}

function parseCursor(cursor: string | undefined, scoped: boolean): ParsedCursor {
  if (cursor === undefined) return { kindIndex: 0, afterId: 0 };
  const parts = cursor.split(":");
  const invalid = () => new AppError("invalid_argument", 400, "invalid_cursor");
  if (scoped && parts.length === 2) {
    const kindIndex = GRAPH_SEARCH_KINDS.indexOf(parts[0] as GraphSearchKind);
    const afterId = Number(parts[1]);
    if (kindIndex < 0 || !Number.isInteger(afterId) || afterId < 0) throw invalid();
    return { kindIndex, afterId };
  }
  if (!scoped && parts.length === 4) {
    const orgId = Number(parts[0]);
    const namespaceId = Number(parts[1]);
    const kindIndex = GRAPH_SEARCH_KINDS.indexOf(parts[2] as GraphSearchKind);
    const afterId = Number(parts[3]);
    if (
      !Number.isInteger(orgId) || orgId <= 0 ||
      !Number.isInteger(namespaceId) || namespaceId <= 0 ||
      kindIndex < 0 || !Number.isInteger(afterId) || afterId < 0
    ) {
      throw invalid();
    }
    return { orgId, namespaceId, kindIndex, afterId };
  }
  throw invalid();
}

/**
 * Index consistency scan (task 3.3, ruling R6): compares authoritative rows
 * against the vector projection and repairs missing/stale/orphan projections
 * by enqueuing the same idempotent index jobs as the write path. Repairs are
 * submissions, not synchronous embeds, so a verify run stays cheap.
 */
export class GraphIndexVerifyService {
  constructor(
    private readonly deps: {
      repos: GraphTargetRepositories;
      vectors: GraphSearchRepository;
      embeddings: GraphIndexEmbeddingSource;
      enqueue: GraphIndexEnqueuer;
    },
  ) {}

  async verify(input: {
    orgId?: Id;
    namespaceId?: Id;
    cursor?: string;
    batchSize?: number;
  }): Promise<GraphIndexVerifySummary> {
    // A half scope would silently fall through to the global cross-org scan.
    if ((input.orgId === undefined) !== (input.namespaceId === undefined)) {
      throw new AppError("invalid_argument", 400, "scope_requires_org_and_namespace");
    }
    const scoped = input.orgId !== undefined && input.namespaceId !== undefined;
    const scopes: Scope[] = scoped
      ? [{ orgId: input.orgId!, namespaceId: input.namespaceId! }]
      : await this.deps.vectors.listScopes();
    const batchSize = Math.min(Math.max(input.batchSize ?? DEFAULT_BATCH, 1), 1000);
    const start = parseCursor(input.cursor, scoped);
    let scopeIndex = 0;
    if (!scoped && start.orgId !== undefined) {
      scopeIndex = scopes.findIndex(
        (scope) => scope.orgId === start.orgId && scope.namespaceId === start.namespaceId,
      );
      if (scopeIndex < 0) throw new AppError("invalid_argument", 400, "invalid_cursor");
    }

    const summary = { scanned: 0, ok: 0, stale: 0, missing: 0, orphan: 0, repaired: 0 };
    const profiles = new Map<number, number | undefined>();
    let budget = batchSize;
    let kindIndex = start.kindIndex;
    let afterId = start.afterId;

    while (budget > 0 && scopeIndex < scopes.length) {
      const scope = scopes[scopeIndex]!;
      const kind = GRAPH_SEARCH_KINDS[kindIndex]!;
      if (!profiles.has(scope.orgId)) {
        const profile = await this.deps.embeddings.primaryProfile(scope.orgId, "embedding");
        profiles.set(scope.orgId, profile?.id);
      }
      const profileId = profiles.get(scope.orgId);
      const rows = await this.deps.vectors.scanTargets({ ...scope, kind, afterId, limit: budget });
      if (rows.length > 0) {
        const ids = rows.map((row) => row.id);
        const vectorRows = await this.deps.vectors.vectorRowsFor({ ...scope, kind, targetIds: ids });
        for (const row of rows) {
          summary.scanned += 1;
          const snapshot = await loadTargetSnapshot(this.deps.repos, scope.orgId, scope.namespaceId, kind, row.id);
          const projections = vectorRows.filter((vector) => vector.targetId === row.id);
          // Intentional: only the primary profile's active projection is compared.
          // Search reads the primary profile only, so other profiles' rows are
          // neither stale nor missing for this scan.
          const active = projections.find(
            (vector) => vector.modelProfileId === profileId && vector.status === "active",
          );
          let repair = false;
          if (snapshot === undefined || !snapshot.live) {
            if (projections.length > 0) {
              summary.orphan += 1;
              repair = true;
            } else {
              summary.ok += 1;
            }
          } else if (
            active !== undefined &&
            (active.targetVersion !== snapshot.version || active.contentHash !== snapshot.hash)
          ) {
            summary.stale += 1;
            repair = true;
          } else if (active === undefined && profileId !== undefined) {
            summary.missing += 1;
            repair = true;
          } else {
            summary.ok += 1;
          }
          if (repair) {
            summary.repaired += 1;
            await this.deps.enqueue.submit({
              ...scope,
              targetType: kind,
              targetId: row.id,
              version: snapshot?.version ?? 0,
            });
          }
        }
        afterId = rows[rows.length - 1]!.id;
      }
      budget -= rows.length;
      if (budget === 0 && rows.length > 0) {
        // Full batch consumed the budget: continue at the same keyset position.
        return { ...summary, nextCursor: this.encodeCursor(scoped, scope, kind, afterId) };
      }
      // Kind exhausted (or empty): advance.
      kindIndex += 1;
      afterId = 0;
      if (kindIndex >= GRAPH_SEARCH_KINDS.length) {
        scopeIndex += 1;
        kindIndex = 0;
      }
    }
    return { ...summary, nextCursor: null };
  }

  private encodeCursor(scoped: boolean, scope: Scope, kind: GraphSearchKind, afterId: number): string {
    return scoped ? `${kind}:${afterId}` : `${scope.orgId}:${scope.namespaceId}:${kind}:${afterId}`;
  }
}

/**
 * Manual full rebuild (manager/owner only at the route): enqueues one index
 * job per live target; the jobs themselves embed and upsert monotonically.
 */
export async function rebuildGraphIndex(
  deps: {
    repos: GraphTargetRepositories;
    vectors: GraphSearchRepository;
    enqueuer: GraphIndexEnqueuer;
  },
  scope: { orgId: Id; namespaceId: Id },
): Promise<{ enqueued: number }> {
  let enqueued = 0;
  for (const kind of GRAPH_SEARCH_KINDS) {
    let afterId = 0;
    for (;;) {
      const rows = await deps.vectors.scanTargets({ ...scope, kind, afterId, limit: 500 });
      if (rows.length === 0) break;
      for (const row of rows) {
        const snapshot = await loadTargetSnapshot(deps.repos, scope.orgId, scope.namespaceId, kind, row.id);
        if (snapshot === undefined || !snapshot.live) continue;
        await deps.enqueuer.submit({ ...scope, targetType: kind, targetId: row.id, version: snapshot.version });
        enqueued += 1;
        if (enqueued >= REBUILD_CAP) return { enqueued };
      }
      afterId = rows[rows.length - 1]!.id;
      if (rows.length < 500) break;
    }
  }
  return { enqueued };
}
