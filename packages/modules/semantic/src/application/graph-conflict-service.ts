import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import { isFactConflictPair, type Fact } from "../domain/fact.js";
import type { GraphRepository } from "./graph-ports.js";
import { requireGraph } from "./graph-service.js";
import type {
  GraphEvidenceView,
  GraphQueryRepository,
  PublishRecordView,
  RelationConflictPair,
} from "./graph-query-ports.js";
import { factDeprecatedEvent, factUpdatedEvent } from "./knowledge-events.js";
import type { KnowledgeTransactions } from "./knowledge-transactions.js";
import type { FactConflict, FactRepository } from "./ports.js";

export type ConflictAction = "keep_a" | "keep_b" | "deprecate_both" | "mark_review";

export interface ConflictCenter {
  factPairs: FactConflict[];
  relationPairs: RelationConflictPair[];
  evidence: GraphEvidenceView[];
  records: PublishRecordView[];
}

export interface ResolveConflictInput {
  orgId: Id;
  namespaceId: Id;
  factA: string;
  factB: string;
  action: ConflictAction;
  reason?: string;
  actorId: Id;
}

export interface ResolveConflictResult {
  action: ConflictAction;
  /** false when the requested state already held: no duplicate writes. */
  applied: boolean;
  facts: Array<{ publicId: string; status: string; version: number }>;
}

/**
 * Conflict center reads and the state-idempotent resolution state machine.
 * Replaying a resolved state is a no-op; a differing state rejects with 409
 * instead of silently overwriting (Task 1.4 ruling 6).
 */
export class GraphConflictService {
  constructor(
    private readonly graphs: GraphRepository,
    private readonly facts: FactRepository,
    private readonly query: GraphQueryRepository,
    private readonly transactions: KnowledgeTransactions,
    private readonly authority: GraphReadContextAuthority,
  ) {}

  async center(
    ctx: AuthorizedGraphReadContext,
    graphPublicId: string,
    input: { subjectId?: Id; limit?: number },
  ): Promise<ConflictCenter> {
    this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    const graph = await requireGraph(this.graphs, ctx.orgId, graphPublicId);
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
    });
    const acl = { readFilter, caller: ctx.caller };
    const limit = input.limit ?? 50;
    const factPairs = await this.facts.listConflicts({
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      subjectId: input.subjectId,
      limit,
      ...acl,
    });
    const relationPairs = await this.query.relationConflicts({
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      subjectId: input.subjectId,
      limit,
      ...acl,
    });
    const factIds = factPairs.flatMap((pair) => [pair.existing.id, pair.conflicting.id]);
    const records = await this.query.publishRecordsFor({
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      targetType: "fact",
      targetIds: factIds,
    });
    const evidence = await this.query.evidenceFor({
      orgId: ctx.orgId,
      namespaceId: graph.namespaceId,
      targets: factIds.map((id) => ({ type: "fact" as const, id })),
      ...acl,
    });
    return { factPairs, relationPairs, evidence, records };
  }

  async resolve(input: ResolveConflictInput): Promise<ResolveConflictResult> {
    if (input.factA === input.factB) {
      throw new AppError("invalid_argument", 400, "fact_a and fact_b must differ");
    }
    return this.transactions.run(async (scope) => {
      const a = await scope.facts.findByPublicId(input.orgId, input.factA);
      const b = await scope.facts.findByPublicId(input.orgId, input.factB);
      if (
        a === undefined ||
        b === undefined ||
        a.namespaceId !== input.namespaceId ||
        b.namespaceId !== input.namespaceId
      ) {
        throw new AppError("not_found", 404, "fact not found");
      }
      // Lock in id order so concurrent resolutions cannot deadlock.
      const [first, second] = a.id < b.id ? [a, b] : [b, a];
      const lockedFirst = await scope.facts.lockByPublicId(input.orgId, first.publicId);
      const lockedSecond = await scope.facts.lockByPublicId(input.orgId, second.publicId);
      if (lockedFirst === undefined || lockedSecond === undefined) {
        throw new AppError("not_found", 404, "fact not found");
      }
      const lockedA = lockedFirst.id === a.id ? lockedFirst : lockedSecond;
      const lockedB = lockedFirst.id === b.id ? lockedFirst : lockedSecond;

      // Only real conflict pairs are resolvable; unrelated facts reject before
      // any state check so a replay can never mask a bad pair.
      if (!isFactConflictPair(lockedA, lockedB)) {
        throw new AppError("not_a_conflict", 409, "facts do not form a conflict pair");
      }
      const plan = this.plan(input.action, lockedA, lockedB);
      if (plan.length === 0) {
        return {
          action: input.action,
          applied: false,
          facts: [lockedA, lockedB].map((fact) => ({
            publicId: fact.publicId,
            status: fact.status,
            version: fact.version,
          })),
        };
      }
      const now = await scope.now();
      const changed: Fact[] = [];
      for (const step of plan) {
        const before = await scope.snapshots.fact(input.orgId, step.fact.id);
        const updated = await scope.facts.setStatus({
          id: step.fact.id,
          status: step.next,
          recordedAt: now,
          updatedBy: input.actorId,
        });
        if (updated === undefined) throw new AppError("not_found", 404, "fact not found");
        const changeKind = step.next === "deprecated" ? "deprecate" : "conflict_mark";
        await scope.revisions.append({
          orgId: updated.orgId,
          namespaceId: updated.namespaceId,
          targetType: "fact",
          targetId: updated.id,
          effectiveFrom: updated.validFrom.toISOString(),
          effectiveTo: updated.validTo === null ? null : updated.validTo.toISOString(),
          value: updated.value,
          changeKind,
          actorId: input.actorId,
          eovId: updated.effectiveOntologyVersionId,
          reason: input.reason ?? "",
          recordedAt: now.toISOString(),
        });
        await scope.publishRecord({
          orgId: updated.orgId,
          namespaceId: updated.namespaceId,
          targetType: "fact",
          targetId: updated.id,
          targetPublicId: updated.publicId,
          version: updated.version,
          action: step.next === "deprecated" ? "deprecate" : "update",
          publishedBy: input.actorId,
          reason: input.reason ?? "",
          snapshotBefore: before,
          snapshotAfter: await scope.snapshots.fact(input.orgId, updated.id),
        });
        await scope.publish(
          step.next === "deprecated"
            ? factDeprecatedEvent(updated)
            : factUpdatedEvent(updated, "conflict_mark"),
        );
        changed.push(updated);
      }
      const byId = new Map(changed.map((fact) => [fact.id, fact] as const));
      return {
        action: input.action,
        applied: true,
        facts: [lockedA, lockedB].map((fact) => {
          const current = byId.get(fact.id) ?? fact;
          return { publicId: current.publicId, status: current.status, version: current.version };
        }),
      };
    });
  }

  /**
   * Desired transitions per side. Already-in-state sides are skipped (replay);
   * an incompatible state (deprecating the winner, reviving a deprecated fact
   * into review) rejects with 409.
   */
  private plan(
    action: ConflictAction,
    a: Fact,
    b: Fact,
  ): Array<{ fact: Fact; next: "deprecated" | "conflicted" }> {
    if (action === "keep_a" || action === "keep_b") {
      const winner = action === "keep_a" ? a : b;
      const loser = action === "keep_a" ? b : a;
      if (winner.status !== "published") {
        throw new AppError("conflict_state", 409, "winning fact is not live");
      }
      return loser.status === "deprecated" ? [] : [{ fact: loser, next: "deprecated" }];
    }
    if (action === "deprecate_both") {
      return [a, b]
        .filter((fact) => fact.status !== "deprecated")
        .map((fact) => ({ fact, next: "deprecated" as const }));
    }
    // mark_review
    const plan: Array<{ fact: Fact; next: "deprecated" | "conflicted" }> = [];
    for (const fact of [a, b]) {
      if (fact.status === "deprecated") {
        throw new AppError("conflict_state", 409, "deprecated fact cannot enter review");
      }
      if (fact.status !== "conflicted") plan.push({ fact, next: "conflicted" });
    }
    return plan;
  }
}
