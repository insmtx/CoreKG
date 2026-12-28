import type { RevisionRecord } from "../../src/domain/revisions.js";
import type {
  KnowledgeTransactions,
  KnowledgeWriteScope,
} from "../../src/application/knowledge-transactions.js";
import type { GraphQueryRepository } from "../../src/application/graph-query-ports.js";
import type { EventRepository, FactRepository } from "../../src/application/ports.js";
import { fakeSnapshots } from "./snapshots.js";

/**
 * In-memory transaction scope for unit tests that only exercise create/list:
 * revisions append without supersede bookkeeping, outbox/publish records are
 * no-ops. Real-PG tests use PostgresKnowledgeTransactions instead.
 */
export function memKnowledgeTransactions(
  facts: FactRepository,
  events: EventRepository = {} as EventRepository,
): KnowledgeTransactions {
  let nextId = 1;
  const versions = new Map<string, number>();
  const scope: KnowledgeWriteScope = {
    facts,
    events,
    revisions: {
      append: async (input) => {
        const key = `${input.targetType}:${input.targetId}`;
        const version = (versions.get(key) ?? 0) + 1;
        versions.set(key, version);
        const record: RevisionRecord = {
          id: nextId++,
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          targetType: input.targetType,
          targetId: input.targetId,
          version,
          effectiveFrom: input.effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          value: input.value,
          changeKind: input.changeKind,
          actorId: input.actorId,
          eovId: input.eovId,
          reason: input.reason ?? "",
          recordedAt: input.recordedAt ?? new Date().toISOString(),
          supersededAt: null,
        };
        return record;
      },
    },
    publish: async () => true,
    publishRecord: async () => undefined,
    snapshots: fakeSnapshots(),
    deleteEvidenceLinks: async () => undefined,
    now: async () => new Date(),
  };
  return { run: async (fn) => fn(scope) };
}

/** Empty read side for tests that never touch graph queries/evidence. */
export function emptyGraphQuery(): GraphQueryRepository {
  return {
    listNodes: async () => ({ items: [], nextCursor: null }),
    findNode: async () => undefined,
    listRelations: async () => ({ items: [], nextCursor: null }),
    relationsForNode: async () => ({ outgoing: [], incoming: [] }),
    neighbors: async () => ({ nodes: [], edges: [] }),
    evidenceFor: async () => [],
    relationConflicts: async () => [],
    publishRecordsFor: async () => [],
  };
}
