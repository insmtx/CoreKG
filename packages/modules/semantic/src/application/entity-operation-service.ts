import { AppError, createId, getRequestContext } from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { AuthorizedGraphReadContext } from "@corekg/permission";
import type { Id } from "@corekg/shared";
import { normalizeEntityName, type Entity } from "../domain/entity.js";
import type { RevisionChangeKind } from "../domain/revisions.js";
import { intervalsOverlap } from "../domain/validity.js";
import {
  parseRevertSummary,
  stateDiff,
  statesEqual,
  TARGET_TYPE_LOCK_ORDER,
  type ChangeAction,
  type EntityOperation,
  type EntityOperationChange,
  type EntityOperationTargetType,
  type OperationObjectState,
  type TargetRef,
} from "../domain/entity-operations.js";
import type { OntologyPort } from "./ports.js";
import { assertNoRuleViolations } from "./ontology-validation.js";
import {
  eventUpdatedEvent,
  factUpdatedEvent,
  relationDeletedEvent,
  relationUpdatedEvent,
} from "./knowledge-events.js";
import type {
  AffectedChange,
  EntityOperationPort,
  EntityOperationRepository,
  EntityOperationResult,
  EntityOperationTransactions,
  MergeInput,
  NewOperationChange,
  OperationHistoryEntry,
  RevertConflict,
  RevertInput,
  RevertResult,
  SplitInput,
  SplitSelection,
  TargetState,
} from "./entity-operation-ports.js";

const DEADLOCK_RETRIES = 3;

/** Operation change actions map onto the registered revision change kinds. */
const CHANGE_KIND: Partial<Record<ChangeAction, RevisionChangeKind>> = {
  retarget: "update",
  deprecate: "deprecate",
  conflict: "conflict_mark",
  restore: "restore",
};

interface OperationScopeIds {
  orgId: Id;
  namespaceId: Id;
}

function versionOf(state: OperationObjectState | null): number | null {
  if (state === null) return null;
  return typeof state.version === "number" ? state.version : null;
}

function ref(targetType: EntityOperationTargetType, targetPublicId: string): TargetRef {
  return { targetType, targetPublicId };
}

function isRetryable(error: unknown): boolean {
  const e = error as { code?: string; constraint?: string };
  if (e.code === "40P01" || e.code === "40001") return true;
  // A concurrent same-key winner committed; the retry replays its operation.
  return e.code === "23505" && e.constraint === "uk_entity_operations_namespace_idempotency";
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Live = not merged and not retired; proposed/reviewing/verified/published/active all qualify. */
function assertMergeable(entity: Entity): void {
  if (entity.mergedInto !== null || entity.status === "merged") {
    throw new AppError("conflict", 409, "entity is already merged");
  }
  if (entity.status === "deprecated" || entity.status === "rejected") {
    throw new AppError("conflict", 409, "deprecated entity cannot participate in a merge");
  }
}

/** Post-lock revalidation of an authoritative snapshot; symmetric for both sides. */
function assertStillMergeable(state: OperationObjectState): void {
  if (
    typeof state.mergedIntoPublicId === "string" ||
    state.status === "merged" ||
    state.status === "deprecated" ||
    state.status === "rejected"
  ) {
    throw new AppError("conflict", 409, "entity changed while merging");
  }
}

function dedupeStates(states: TargetState[]): TargetState[] {
  const seen = new Map<Id, TargetState>();
  for (const state of states) seen.set(state.id, state);
  return [...seen.values()].sort((a, b) => a.id - b.id);
}

export class EntityOperationService implements EntityOperationPort {
  constructor(
    private readonly transactions: EntityOperationTransactions,
    private readonly ontology: OntologyPort,
  ) {}

  /** Namespace of an operation (or legacy audit) for route-level authorization. */
  async operationNamespace(orgId: Id, publicId: string): Promise<Id> {
    return this.transactions.run(async ({ operations }) => {
      const scope = await operations.findOperationScope(publicId);
      if (scope === undefined || scope.orgId !== orgId) {
        throw new AppError("not_found", 404, "entity operation not found");
      }
      return scope.namespaceId;
    });
  }

  /**
   * Read-only history. The context is an unforgeable capability minted only
   * after a namespace read authorization, so org/namespace scoping here is
   * already permission-checked; every filter is pushed into SQL.
   */
  async listOperations(
    ctx: AuthorizedGraphReadContext,
    input: { entityPublicId?: string; limit?: number },
  ): Promise<OperationHistoryEntry[]> {
    return this.transactions.run(async ({ operations }) =>
      operations.listOperations({
        orgId: ctx.orgId,
        namespaceId: ctx.namespaceId,
        ...(input.entityPublicId !== undefined ? { entityPublicId: input.entityPublicId } : {}),
        limit: Math.min(Math.max(input.limit ?? 50, 1), 200),
      }),
    );
  }

  /** Operation detail with its changeset; legacy audits have no changeset → 404. */
  async getOperation(
    ctx: AuthorizedGraphReadContext,
    publicId: string,
  ): Promise<{ entry: OperationHistoryEntry; changes: EntityOperationChange[] }> {
    return this.transactions.run(async ({ operations }) => {
      const entries = await operations.listOperations({
        orgId: ctx.orgId,
        namespaceId: ctx.namespaceId,
        operationPublicId: publicId,
        limit: 1,
      });
      const entry = entries[0];
      if (entry === undefined) {
        throw new AppError("not_found", 404, "entity operation not found");
      }
      return { entry, changes: await operations.listChanges(entry.operation.id) };
    });
  }

  /**
   * Pre-guard replay lookup: a committed same-key operation outranks any
   * current-state conflict (decided candidate, same-root entities). Scoped to
   * the namespace; org safety comes from the caller's org-scoped resolution.
   */
  async replay(namespaceId: Id, idempotencyKey: string): Promise<EntityOperationResult | null> {
    return this.transactions.run(async ({ operations }) => {
      const operation = await operations.findOperationByIdempotencyKey(namespaceId, idempotencyKey);
      if (operation === undefined) return null;
      return this.resultOf(operation, await operations.listChanges(operation.id));
    });
  }

  async merge(input: MergeInput): Promise<EntityOperationResult> {
    return this.withRetry(() =>
      this.transactions.run(async (scope) => {
        const { operations, entities, resolutions } = scope;
        const replay = await operations.findOperationByIdempotencyKey(
          input.namespaceId,
          input.idempotencyKey,
        );
        if (replay !== undefined) {
          return this.resultOf(replay, await operations.listChanges(replay.id));
        }

        const canonical = await entities.findByPublicId(input.orgId, input.canonicalPublicId);
        const merged = await entities.findByPublicId(input.orgId, input.mergedPublicId);
        if (canonical === undefined || merged === undefined) {
          throw new AppError("not_found", 404, "entity not found");
        }
        if (canonical.namespaceId !== input.namespaceId || merged.namespaceId !== input.namespaceId) {
          throw new AppError("invalid_argument", 400, "entities must be in the same namespace");
        }
        if (canonical.id === merged.id) {
          throw new AppError("conflict", 409, "cannot merge an entity into itself");
        }
        assertMergeable(canonical);
        assertMergeable(merged);
        if (canonical.classId !== merged.classId) {
          throw new AppError("conflict", 409, "entities must share the same logical class");
        }

        let candidateId: Id | undefined;
        if (input.resolutionCandidatePublicId !== undefined) {
          const candidate = await resolutions.findCandidate(
            input.orgId,
            input.resolutionCandidatePublicId,
          );
          if (candidate === undefined) {
            throw new AppError("not_found", 404, "resolution candidate not found");
          }
          if (candidate.status !== "proposed") {
            throw new AppError("conflict", 409, "resolution candidate already decided");
          }
          candidateId = candidate.id;
        }

        const relations = dedupeStates([
          ...(await operations.listRelationStatesByEntity(merged.id)),
          ...(await operations.listRelationStatesByEntity(canonical.id)),
        ]);
        const facts = dedupeStates([
          ...(await operations.listFactStatesByEntity(merged.id)),
          ...(await operations.listFactStatesByEntity(canonical.id)),
        ]);
        const events = await operations.listEventStatesByEntity(merged.id);
        const aliases = dedupeStates([
          ...(await operations.listAliasStatesByEntity(merged.id)),
          ...(await operations.listAliasStatesByEntity(canonical.id)),
        ]);
        const links: TargetState[] = [
          ...(await operations.listEvidenceLinkStates("entity", merged.id)),
        ];
        // Evidence on the affected relations/facts/events moves with duplicate deprecation.
        for (const r of relations) {
          links.push(...(await operations.listEvidenceLinkStates("relation", r.id)));
        }
        for (const f of facts) {
          links.push(...(await operations.listEvidenceLinkStates("fact", f.id)));
        }
        for (const e of events) {
          links.push(...(await operations.listEvidenceLinkStates("event", e.id)));
        }
        const evidenceLinks = dedupeStates(links);

        await this.lockAll(operations, {
          entity: [canonical.id, merged.id],
          relation: relations.map((r) => r.id),
          fact: facts.map((f) => f.id),
          event: events.map((e) => e.id),
          alias: aliases.map((a) => a.id),
          evidence_link: evidenceLinks.map((l) => l.id),
        });

        // A concurrent same-key winner may have committed while we waited on locks.
        const raced = await operations.findOperationByIdempotencyKey(input.namespaceId, input.idempotencyKey);
        if (raced !== undefined) {
          return this.resultOf(raced, await operations.listChanges(raced.id));
        }

        // Authoritative post-lock snapshots; either side may have changed while we waited.
        const canonicalBefore = await this.requireState(operations, "entity", canonical.id);
        const mergedBefore = await this.requireState(operations, "entity", merged.id);
        assertStillMergeable(canonicalBefore);
        assertStillMergeable(mergedBefore);
        if (canonicalBefore.classKey !== mergedBefore.classKey) {
          throw new AppError("conflict", 409, "entity class changed while merging");
        }
        const relBefore = await this.reload(operations, "relation", relations);
        const factBefore = await this.reload(operations, "fact", facts);
        const eventBefore = await this.reload(operations, "event", events);
        const aliasBefore = await this.reload(operations, "alias", aliases);
        const linkBefore = await this.reload(operations, "evidence_link", evidenceLinks);

        const changes: NewOperationChange[] = [];
        // Canonical participates but its entity row is unchanged.
        changes.push(this.skipChange("entity", canonical.id, canonical.publicId, canonicalBefore));

        const deprecatedRelations = await this.retargetRelations(
          operations, changes, relBefore, merged.publicId, canonical.publicId, input,
        );
        await this.retargetFacts(operations, changes, factBefore, merged.publicId, canonical.publicId, input);
        await this.retargetEvents(operations, changes, eventBefore, merged.publicId, canonical.publicId, input);
        await this.migrateAliases(
          operations, changes, aliasBefore, merged, canonical, input,
        );
        await this.retargetEvidence(
          operations, changes, linkBefore, merged.publicId, canonical.publicId, deprecatedRelations, input,
        );

        // Merged entity last: status='merged' + merged_into + version+1.
        const mergedNext: OperationObjectState = {
          ...mergedBefore,
          status: "merged",
          mergedIntoPublicId: canonical.publicId,
        };
        await this.applyAndRecord(
          operations, changes, "entity", merged.id, merged.publicId, "merge",
          mergedBefore, mergedNext, versionOf(mergedBefore), input,
        );
        const mergedAfter = await this.requireState(operations, "entity", merged.id);

        const operation = await operations.insertOperation({
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          operationType: "merge",
          idempotencyKey: input.idempotencyKey,
          actorId: input.actorId,
          actorType: input.actorType ?? "user",
          reason: input.reason,
          beforeSnapshot: mergedBefore,
          afterSnapshot: mergedAfter,
        });
        await operations.insertChanges(operation.id, changes);
        // Candidate mappings follow the merge identity (Task 2.4 ruling 8).
        await operations.appendMergeCandidateMappings(merged.id, canonical.id, canonical.publicId);

        if (candidateId !== undefined) {
          await resolutions.markCandidate(candidateId, "accepted", {
            decidedBy: input.actorId,
            reason: input.reason,
          });
        }
        // Legacy audit stays in the same transaction; an orphan audit is a clean conflict.
        try {
          await resolutions.insertMerge({
            orgId: input.orgId,
            namespaceId: input.namespaceId,
            canonicalId: canonical.id,
            mergedId: merged.id,
            mergedBy: input.actorId,
            reason: input.reason,
          });
        } catch (error) {
          const e = error as { code?: string; constraint?: string };
          if (e.code === "23505" && e.constraint === "uk_entity_merges_merged") {
            throw new AppError("conflict", 409, "entity already has a legacy merge audit");
          }
          throw error;
        }

        await operations.appendEvent(this.event(input.orgId, input.namespaceId, "entity.merged", merged.id, versionOf(mergedAfter) ?? 1, {
          source_entity_id: String(merged.id),
          target_entity_id: String(canonical.id),
        }));
        await operations.appendEvent(this.event(input.orgId, input.namespaceId, "entity.updated", canonical.id, versionOf(canonicalBefore) ?? 1, {
          entity_id: String(canonical.id),
        }));

        return this.resultOf(operation, changes);
      }).catch((error: unknown) =>
        this.replayCommitted(input.namespaceId, input.idempotencyKey, error),
      ),
    );
  }

  async split(input: SplitInput): Promise<EntityOperationResult> {
    return this.withRetry(() =>
      this.transactions.run(async (scope) => {
        const { operations, entities, resolutions } = scope;
        const replay = await operations.findOperationByIdempotencyKey(
          input.namespaceId,
          input.idempotencyKey,
        );
        if (replay !== undefined) {
          return this.resultOf(replay, await operations.listChanges(replay.id));
        }

        const source = await entities.findByPublicId(input.orgId, input.sourcePublicId);
        if (source === undefined) {
          throw new AppError("not_found", 404, "entity not found");
        }
        if (source.namespaceId !== input.namespaceId) {
          throw new AppError("invalid_argument", 400, "entity is in another namespace");
        }
        if (source.mergedInto !== null || source.status === "merged") {
          throw new AppError("conflict", 409, "cannot split a merged entity");
        }
        if (source.status === "deprecated" || source.status === "rejected") {
          throw new AppError("conflict", 409, "cannot split a retired entity");
        }
        const ref = await this.ontology.resolveClass(source.namespaceId, { classId: source.classId });
        if (ref === undefined) {
          throw new AppError("conflict", 409, "entity class is not in the bound ontology");
        }
        const validation = await this.ontology.validateEntity({
          namespaceId: source.namespaceId,
          classKey: ref.classKey,
          properties: source.properties,
          entityId: source.id,
        });
        assertNoRuleViolations(validation, source.publicId);
        if (!validation.ok) {
          const error = validation.errors[0]!;
          throw new AppError("invalid_argument", 400, `split rejected: ${error.code} on ${error.field}`);
        }
        const selections = this.normalizeSelections(input.splits);

        // Resolve each target: restore a merged child of source, or create a sibling.
        const targets: Array<{ selection: SplitSelection; restore?: Entity; created?: Entity }> = [];
        for (const selection of selections) {
          const normalized = normalizeEntityName(selection.name);
          let restore: Entity | undefined;
          if (selection.mergedEntityPublicId !== undefined) {
            const candidate = await entities.findByPublicId(input.orgId, selection.mergedEntityPublicId);
            if (
              candidate === undefined ||
              candidate.mergedInto !== source.id ||
              candidate.status !== "merged"
            ) {
              throw new AppError("conflict", 409, "merged_entity_public_id is not a merged child of the source");
            }
            restore = candidate;
          } else {
            const hits = await resolutions.findByName({
              namespaceId: source.namespaceId,
              classId: ref.classId,
              normalizedName: normalized,
            });
            if (hits.some((hit) => hit.mergedInto === null)) {
              throw new AppError("conflict", 409, `${selection.name} is already a live entity`);
            }
            const mergedHit = hits.find((hit) => hit.mergedInto !== null);
            if (mergedHit !== undefined) {
              if (mergedHit.mergedInto !== source.id) {
                throw new AppError("conflict", 409, `${selection.name} belongs to another entity`);
              }
              restore = await entities.findById(mergedHit.id);
            }
          }
          targets.push({ selection, ...(restore === undefined ? {} : { restore }) });
        }

        // Gather objects selected for migration; they must belong to source.
        const migrated = await this.gatherMigrations(operations, input, source);

        const targetEntityIds = targets.flatMap((t) => (t.restore === undefined ? [] : [t.restore.id]));
        await this.lockAll(operations, {
          entity: [source.id, ...targetEntityIds],
          relation: migrated.relations.map((r) => r.id),
          fact: migrated.facts.map((f) => f.id),
          event: migrated.events.map((e) => e.id),
          alias: migrated.aliases.map((a) => a.id),
          evidence_link: [],
        });

        const raced = await operations.findOperationByIdempotencyKey(input.namespaceId, input.idempotencyKey);
        if (raced !== undefined) {
          return this.resultOf(raced, await operations.listChanges(raced.id));
        }

        const sourceBefore = await this.requireState(operations, "entity", source.id);
        const changes: NewOperationChange[] = [];
        changes.push(this.skipChange("entity", source.id, source.publicId, sourceBefore));

        const splitIds: Id[] = [];
        const produced: Array<{ id: Id; publicId: string }> = [];
        for (const target of targets) {
          const selection = target.selection;
          let targetEntity: Entity;
          if (target.restore !== undefined) {
            const before = await this.requireState(operations, "entity", target.restore.id);
            // Restore the pre-merge status from the change set; legacy merges fall back to active.
            const mergeChange = await operations.findMergeChangeForEntity(target.restore.id);
            const originalStatus =
              mergeChange?.beforeState !== null && mergeChange?.beforeState !== undefined &&
              typeof mergeChange.beforeState.status === "string" &&
              mergeChange.beforeState.status !== "merged" &&
              mergeChange.beforeState.status !== "deprecated"
                ? mergeChange.beforeState.status
                : "active";
            const next: OperationObjectState = { ...before, status: originalStatus, mergedIntoPublicId: null };
            await this.applyAndRecord(
              operations, changes, "entity", target.restore.id, target.restore.publicId, "restore",
              before, next, versionOf(before), input,
            );
            targetEntity = { ...target.restore, status: originalStatus as Entity["status"], mergedInto: null };
            // The child is live again; drop the legacy audit so it can be re-merged.
            await operations.deleteLegacyMergeAudit(target.restore.id);
          } else {
            const created = await entities.insert({
              orgId: source.orgId,
              namespaceId: source.namespaceId,
              classId: ref.classId,
              classKey: ref.classKey,
              effectiveOntologyVersionId: ref.eovId,
              canonicalName: selection.name.trim(),
              normalizedName: normalizeEntityName(selection.name),
              properties: source.properties,
              visibility: source.visibility,
              confidence: null,
              createdBy: input.actorId,
              status: "active",
            });
            const after = await this.requireState(operations, "entity", created.id);
            changes.push({
              targetType: "entity", targetId: created.id, targetPublicId: created.publicId,
              changeAction: "create", beforeState: null, afterState: after,
              beforeVersion: null, afterVersion: versionOf(after),
            });
            await operations.appendEvent(this.event(input.orgId, input.namespaceId, "entity.created", created.id, versionOf(after) ?? 1, {
              entity_id: String(created.id),
            }));
            targetEntity = created;
          }
          splitIds.push(targetEntity.id);
          produced.push({ id: targetEntity.id, publicId: targetEntity.publicId });

          // Migrate only this selection's objects from source to its target.
          const inSelection = (publicIds: string[] | undefined, state: OperationObjectState): boolean =>
            (publicIds ?? []).includes(String(state.publicId));
          const relMap = await this.reload(
            operations, "relation", migrated.relations.filter((r) => inSelection(selection.relations, r.state)),
          );
          const factMap = await this.reload(
            operations, "fact", migrated.facts.filter((f) => inSelection(selection.facts, f.state)),
          );
          const eventMap = await this.reload(
            operations, "event", migrated.events.filter((e) => inSelection(selection.events, e.state)),
          );
          const aliasMap = await this.reload(
            operations, "alias", migrated.aliases.filter((a) => inSelection(selection.aliases, a.state)),
          );
          await this.retargetRelations(operations, changes, relMap, source.publicId, targetEntity.publicId, input);
          await this.retargetFacts(operations, changes, factMap, source.publicId, targetEntity.publicId, input);
          await this.retargetEvents(operations, changes, eventMap, source.publicId, targetEntity.publicId, input);
          await this.migrateSplitAliases(operations, changes, aliasMap, source, targetEntity);
        }

        const operation = await operations.insertOperation({
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          operationType: "split",
          idempotencyKey: input.idempotencyKey,
          actorId: input.actorId,
          actorType: input.actorType ?? "user",
          reason: input.reason,
          beforeSnapshot: sourceBefore,
          afterSnapshot: sourceBefore,
        });
        await operations.insertChanges(operation.id, changes);
        await resolutions.insertSplit({
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          sourceEntityId: source.id,
          splitIds,
          operator: input.actorId,
          reason: input.reason,
        });
        // Candidate mappings follow the split identity (Task 2.4 ruling 8).
        await operations.appendSplitCandidateMappings(source.id, produced);
        await operations.appendEvent(this.event(input.orgId, input.namespaceId, "entity.updated", source.id, versionOf(sourceBefore) ?? 1, {
          entity_id: String(source.id),
        }));
        return this.resultOf(operation, changes);
      }).catch((error: unknown) =>
        this.replayCommitted(input.namespaceId, input.idempotencyKey, error),
      ),
    );
  }

  async revert(input: RevertInput): Promise<RevertResult> {
    return this.withRetry(async () => {
      const outcome = await this.transactions.run(async (scope) => {
        const { operations, entities, resolutions } = scope;
        const original = await operations.findOperationByPublicId(input.operationPublicId);
        if (original === undefined) {
          if (await operations.legacyAuditExists(input.operationPublicId)) {
            throw new AppError("conflict", 409, "operation_not_revertable");
          }
          throw new AppError("not_found", 404, "entity operation not found");
        }
        if (original.operationType !== "merge" && original.operationType !== "split") {
          throw new AppError("conflict", 409, "only merge/split operations can be reverted");
        }
        const replay = await operations.findOperationByIdempotencyKey(
          original.namespaceId,
          input.idempotencyKey,
        );
        if (replay !== undefined) {
          if (replay.reversesOperationId !== original.id) {
            throw new AppError("conflict", 409, "idempotency key already used for another operation");
          }
          return { kind: "ok" as const, summary: this.revertSummaryOf(replay) };
        }
        if (original.status === "reverted") {
          throw new AppError("conflict", 409, "operation already reverted");
        }
        const originalChanges = await operations.listChanges(original.id);
        if (originalChanges.length === 0) {
          throw new AppError("conflict", 409, "operation_not_revertable");
        }

        // Lock pending objects in the fixed order; restored changes are skipped and
        // rows deleted by an earlier restore are handled per-change, not here.
        const idsByType = new Map<EntityOperationTargetType, Id[]>();
        for (const change of originalChanges) {
          if (change.revertStatus === "restored") continue;
          const list = idsByType.get(change.targetType) ?? [];
          list.push(change.targetId);
          idsByType.set(change.targetType, list);
        }
        for (const type of TARGET_TYPE_LOCK_ORDER) {
          const ids = [...new Set(idsByType.get(type) ?? [])].sort((a, b) => a - b);
          for (const id of ids) {
            await operations.lockTarget(type, id);
          }
        }

        const raced = await operations.findOperationByIdempotencyKey(original.namespaceId, input.idempotencyKey);
        if (raced !== undefined) {
          if (raced.reversesOperationId !== original.id) {
            throw new AppError("conflict", 409, "idempotency key already used for another operation");
          }
          return { kind: "ok" as const, summary: this.revertSummaryOf(raced) };
        }

        const latestReverse = await operations.latestReverseOperation(original.id);
        const restored: TargetRef[] = [];
        const conflicts: RevertConflict[] = [];
        const attemptChanges: NewOperationChange[] = [];

        // Created entities are deleted last: their dependents (relations,
        // aliases) must be restored first or the delete hits a foreign key.
        const ordered = this.orderChanges(originalChanges);
        const isCreatedEntity = (c: EntityOperationChange): boolean =>
          c.targetType === "entity" && c.beforeState === null;
        const sequence = [...ordered.filter((c) => !isCreatedEntity(c)), ...ordered.filter(isCreatedEntity)];
        const restoredEntityIds = new Set<Id>();
        const aliasOwnerPublicIds = new Set<string>();
        for (const change of sequence) {
          const target = ref(change.targetType, change.targetPublicId);
          if (change.revertStatus === "restored") {
            restored.push(target);
            attemptChanges.push(this.attemptChange(change, "skip", change.beforeState, null));
            continue;
          }
          const current = (await operations.loadState(change.targetType, change.targetId)) ?? null;
          const matchesAfter =
            statesEqual(current, change.afterState) &&
            (change.afterVersion === null || versionOf(current) === change.afterVersion);
          if (!matchesAfter) {
            const diff = stateDiff(change.afterState, current);
            await operations.projectChange(change.id, {
              revertStatus: "conflict",
              revertResult: { current, diff },
            });
            conflicts.push({ target, diff });
            attemptChanges.push(this.attemptChange(change, "conflict", current, null));
            continue;
          }
          if (statesEqual(change.beforeState, change.afterState)) {
            await operations.projectChange(change.id, { revertStatus: "restored", revertResult: { restored: true } });
            restored.push(target);
            attemptChanges.push(this.attemptChange(change, "skip", change.beforeState, null));
            continue;
          }
          const outcome = await this.restoreObject(operations, change);
          if (outcome.ok) {
            await operations.projectChange(change.id, { revertStatus: "restored", revertResult: { restored: true } });
            restored.push(target);
            attemptChanges.push(this.attemptChange(change, "restore", outcome.after, null));
            const identity = {
              id: change.targetId,
              orgId: original.orgId,
              namespaceId: original.namespaceId,
              version: versionOf(outcome.after) ?? 1,
            };
            if (change.targetType === "relation") {
              await operations.appendEvent(
                change.beforeState === null
                  ? relationDeletedEvent({ ...identity, version: versionOf(change.afterState) ?? 1 })
                  : relationUpdatedEvent(identity),
              );
            } else if (change.targetType === "fact") {
              await operations.appendEvent(factUpdatedEvent(identity, "restore"));
            } else if (change.targetType === "event") {
              await operations.appendEvent(eventUpdatedEvent(identity, "restore"));
            } else if (change.targetType === "alias") {
              // A migration changes both owners' content; notify each of them.
              for (const state of [change.beforeState, change.afterState]) {
                if (typeof state?.entityPublicId === "string") aliasOwnerPublicIds.add(state.entityPublicId);
              }
            }
            if (change.targetType === "entity") {
              restoredEntityIds.add(change.targetId);
              if (change.beforeState === null) {
                await operations.appendEvent(this.event(original.orgId, original.namespaceId, "entity.deleted", change.targetId, versionOf(change.afterState) ?? 1, {
                  entity_id: String(change.targetId),
                }));
              }
            }
          } else {
            const diff = stateDiff(change.afterState, current);
            await operations.projectChange(change.id, {
              revertStatus: "conflict",
              revertResult: { current, diff, error: outcome.error },
            });
            conflicts.push({ target, diff });
            attemptChanges.push(this.attemptChange(change, "conflict", current, null));
          }
        }

        if (restored.length === 0) {
          // Commit the conflict projections, then fail without a reverse row.
          return { kind: "conflict" as const, conflicts };
        }

        const allRestored = conflicts.length === 0;
        const reverseType = original.operationType === "merge" ? "revert_merge" : "revert_split";
        const summary: RevertResult = {
          operationStatus: allRestored ? "reverted" : "partially_reverted",
          restored,
          conflicts,
        };
        const reverse = await operations.insertOperation({
          orgId: original.orgId,
          namespaceId: original.namespaceId,
          operationType: reverseType,
          idempotencyKey: input.idempotencyKey,
          actorId: input.actorId,
          actorType: "user",
          reason: input.reason,
          beforeSnapshot: null,
          afterSnapshot: null,
          reversesOperationId: original.id,
          retryOfOperationId: latestReverse?.id ?? null,
          revertSummary: summary as unknown as Record<string, unknown>,
        });
        await operations.insertChanges(reverse.id, attemptChanges);

        await operations.projectOperation(original.id, {
          status: allRestored ? "reverted" : "partially_reverted",
          revertStatus: allRestored ? "restored" : "conflict",
          revertSummary: summary as unknown as Record<string, unknown>,
          ...(allRestored ? { revertedByOperationId: reverse.id } : {}),
        });

        // The legacy audit follows the merged entity: once its merge change is
        // restored the entity is live again and may be re-merged.
        const mergedChange = originalChanges.find(
          (c) => c.targetType === "entity" && c.changeAction === "merge",
        );
        if (
          mergedChange !== undefined &&
          restored.some((r) => r.targetType === "entity" && r.targetPublicId === mergedChange.targetPublicId)
        ) {
          await operations.deleteLegacyMergeAudit(mergedChange.targetId);
        }
        // Split revert re-merges restored children: give them their audit back.
        if (original.operationType === "split") {
          for (const change of originalChanges) {
            if (
              change.targetType !== "entity" ||
              change.changeAction !== "restore" ||
              !restoredEntityIds.has(change.targetId)
            ) {
              continue;
            }
            const canonicalPublicId = change.beforeState?.mergedIntoPublicId;
            if (typeof canonicalPublicId !== "string") continue;
            const canonical = await entities.findByPublicId(original.orgId, canonicalPublicId);
            if (canonical === undefined) continue;
            await resolutions.insertMerge({
              orgId: original.orgId,
              namespaceId: original.namespaceId,
              canonicalId: canonical.id,
              mergedId: change.targetId,
              mergedBy: input.actorId,
              reason: input.reason,
            });
          }
        }
        const restoredEntityPublicIds = new Set(
          restored.filter((r) => r.targetType === "entity").map((r) => r.targetPublicId),
        );
        const notifiedEntityPublicIds = new Set<string>();
        for (const change of originalChanges) {
          if (
            change.targetType === "entity" &&
            restoredEntityPublicIds.has(change.targetPublicId) &&
            !statesEqual(change.beforeState, change.afterState)
          ) {
            await operations.appendEvent(this.event(original.orgId, original.namespaceId, "entity.updated", change.targetId, (versionOf(change.afterState) ?? 1) + 1, {
              entity_id: String(change.targetId),
            }));
            notifiedEntityPublicIds.add(change.targetPublicId);
          }
        }
        // Alias-only content changes do not bump the owning entity's version;
        // notify owners the entity loop above did not already notify (a skip
        // change restores the canonical entity without a version bump).
        for (const ownerPublicId of aliasOwnerPublicIds) {
          if (notifiedEntityPublicIds.has(ownerPublicId)) continue;
          const owner = await entities.findByPublicId(original.orgId, ownerPublicId);
          if (owner === undefined || owner.namespaceId !== original.namespaceId) continue;
          await operations.appendEvent(this.event(original.orgId, original.namespaceId, "entity.updated", owner.id, owner.version, {
            entity_id: String(owner.id),
          }));
        }
        return { kind: "ok" as const, summary };
      });
      if (outcome.kind === "conflict") {
        throw new AppError("conflict", 409, "revert restored no objects", { conflicts: outcome.conflicts });
      }
      return outcome.summary;
    });
  }

  // ---- shared helpers ----

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let last: unknown;
    for (let attempt = 0; attempt < DEADLOCK_RETRIES; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        if (!isRetryable(error) || attempt === DEADLOCK_RETRIES - 1) throw error;
        last = error;
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
    throw last;
  }

  /**
   * A committed same-key winner outranks any failure its effects caused (stale
   * pre-lock reads, dropped lock targets, idempotency unique violations). The
   * lookup runs in a fresh transaction so READ COMMITTED sees the winner after
   * the failed attempt rolled back; without a winner the original error stands.
   */
  private async replayCommitted(
    namespaceId: Id,
    idempotencyKey: string,
    error: unknown,
  ): Promise<EntityOperationResult> {
    return this.transactions.run(async ({ operations }) => {
      const winner = await operations.findOperationByIdempotencyKey(namespaceId, idempotencyKey);
      if (winner === undefined) throw error;
      return this.resultOf(winner, await operations.listChanges(winner.id));
    });
  }

  private event(
    orgId: Id,
    namespaceId: Id,
    type: string,
    aggregateId: Id,
    aggregateVersion: number,
    payload: Record<string, unknown>,
  ): EventEnvelope {
    return {
      event_id: createId(),
      event_type: type,
      event_version: 1,
      aggregate_type: "entity",
      aggregate_id: String(aggregateId),
      aggregate_version: aggregateVersion,
      org_id: String(orgId),
      namespace_id: String(namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload,
    };
  }

  private async lockAll(
    operations: EntityOperationRepository,
    ids: Record<EntityOperationTargetType, Id[]>,
  ): Promise<void> {
    for (const type of TARGET_TYPE_LOCK_ORDER) {
      const sorted = [...new Set(ids[type])].sort((a, b) => a - b);
      for (const id of sorted) {
        const locked = await operations.lockTarget(type, id);
        if (!locked) {
          throw new AppError("conflict", 409, `${type} ${id} disappeared before locking`);
        }
      }
    }
  }

  private async requireState(
    operations: EntityOperationRepository,
    type: EntityOperationTargetType,
    id: Id,
  ): Promise<OperationObjectState> {
    const state = await operations.loadState(type, id);
    if (state === undefined) {
      throw new AppError("conflict", 409, `${type} ${id} disappeared`);
    }
    return state;
  }

  private async reload(
    operations: EntityOperationRepository,
    type: EntityOperationTargetType,
    states: TargetState[],
  ): Promise<Map<Id, OperationObjectState>> {
    const map = new Map<Id, OperationObjectState>();
    for (const { id } of states) {
      map.set(id, await this.requireState(operations, type, id));
    }
    return map;
  }

  private skipChange(
    type: EntityOperationTargetType,
    id: Id,
    publicId: string,
    state: OperationObjectState,
  ): NewOperationChange {
    return {
      targetType: type, targetId: id, targetPublicId: publicId, changeAction: "skip",
      beforeState: state, afterState: state,
      beforeVersion: versionOf(state), afterVersion: versionOf(state),
    };
  }

  private async applyAndRecord(
    operations: EntityOperationRepository,
    changes: NewOperationChange[],
    type: EntityOperationTargetType,
    id: Id,
    publicId: string,
    action: ChangeAction,
    before: OperationObjectState,
    next: OperationObjectState,
    expectedVersion: number | null,
    scope: OperationScopeIds,
  ): Promise<void> {
    const ok = await operations.applyState(type, id, next, expectedVersion);
    if (!ok) {
      throw new AppError("conflict", 409, `${type} changed concurrently`);
    }
    const after = await operations.loadState(type, id);
    changes.push({
      targetType: type, targetId: id, targetPublicId: publicId, changeAction: action,
      beforeState: before, afterState: after ?? null,
      beforeVersion: versionOf(before), afterVersion: versionOf(after ?? null),
    });
    // Relation/fact/event lifecycle events are emitted here, in the operation
    // transaction; entity events stay explicit at the operation level.
    const identity = { id, orgId: scope.orgId, namespaceId: scope.namespaceId, version: versionOf(after ?? null) ?? 1 };
    if (type === "relation") {
      await operations.appendEvent(relationUpdatedEvent(identity));
    } else if (type === "fact") {
      await operations.appendEvent(factUpdatedEvent(identity, CHANGE_KIND[action] ?? "update"));
    } else if (type === "event") {
      await operations.appendEvent(eventUpdatedEvent(identity, CHANGE_KIND[action] ?? "update"));
    }
  }

  /** Retarget relations touching `from` onto `to`; deprecate self-loops and overlapping duplicates. */
  private async retargetRelations(
    operations: EntityOperationRepository,
    changes: NewOperationChange[],
    before: Map<Id, OperationObjectState>,
    fromPublicId: string,
    toPublicId: string,
    scope: OperationScopeIds,
  ): Promise<Map<Id, Id>> {
    const planned = [...before.entries()].map(([id, state]) => ({
      id,
      state,
      subject: state.subjectPublicId === fromPublicId ? toPublicId : state.subjectPublicId,
      object: state.objectPublicId === fromPublicId ? toPublicId : state.objectPublicId,
    }));
    // Group by (relationKey, subject, object); keep the earliest publisher in each overlap cluster.
    const kept = new Map<string, Array<{ id: Id; state: OperationObjectState }>>();
    const deprecatedBy = new Map<Id, Id>();
    const ordered = [...planned].sort((a, b) =>
      String(a.state.createdAt).localeCompare(String(b.state.createdAt)) || a.id - b.id,
    );
    for (const rel of ordered) {
      // Legacy rows have no relation_key; fall back to the immutable type id.
      const typeKey = rel.state.relationKey === null || rel.state.relationKey === undefined
        ? `type:${String(rel.state.relationTypeId)}`
        : String(rel.state.relationKey);
      const key = `${typeKey}|${String(rel.subject)}|${String(rel.object)}`;
      const cluster = kept.get(key) ?? [];
      const overlaps = cluster.find((k) =>
        intervalsOverlap(
          new Date(String(rel.state.validFrom)),
          rel.state.validTo === null ? null : new Date(String(rel.state.validTo)),
          new Date(String(k.state.validFrom)),
          k.state.validTo === null ? null : new Date(String(k.state.validTo)),
        ),
      );
      const isSelfLoop = rel.subject === rel.object;
      if (isSelfLoop || overlaps !== undefined) {
        const next: OperationObjectState = { ...rel.state, status: "deprecated" };
        await this.applyAndRecord(
          operations, changes, "relation", rel.id, String(rel.state.publicId), "deprecate",
          rel.state, next, versionOf(rel.state), scope,
        );
        if (overlaps !== undefined) deprecatedBy.set(rel.id, overlaps.id);
        continue;
      }
      cluster.push({ id: rel.id, state: rel.state });
      kept.set(key, cluster);
      const changed = rel.subject !== rel.state.subjectPublicId || rel.object !== rel.state.objectPublicId;
      if (changed) {
        const next: OperationObjectState = { ...rel.state, subjectPublicId: rel.subject, objectPublicId: rel.object };
        await this.applyAndRecord(
          operations, changes, "relation", rel.id, String(rel.state.publicId), "retarget",
          rel.state, next, versionOf(rel.state), scope,
        );
      }
    }
    return deprecatedBy;
  }

  // Aliases/evidence links have no version column; the row lock plus
  // full-state comparison guards them instead of an expectedVersion.
  private async retargetFacts(
    operations: EntityOperationRepository,
    changes: NewOperationChange[],
    before: Map<Id, OperationObjectState>,
    fromPublicId: string,
    toPublicId: string,
    scope: OperationScopeIds,
  ): Promise<void> {
    const targetFacts = [...before.values()].filter((f) => f.subjectPublicId === toPublicId);
    for (const [id, state] of before) {
      if (state.subjectPublicId !== fromPublicId) continue;
      const overlap = targetFacts.find(
        (f) =>
          f.predicate === state.predicate &&
          f.propertyKey === state.propertyKey &&
          intervalsOverlap(
            new Date(String(state.validFrom)),
            state.validTo === null ? null : new Date(String(state.validTo)),
            new Date(String(f.validFrom)),
            f.validTo === null ? null : new Date(String(f.validTo)),
          ),
      );
      let action: ChangeAction = "retarget";
      let status = state.status;
      if (overlap !== undefined) {
        if (sameValue(overlap.value, state.value)) {
          action = "deprecate";
          status = "deprecated";
        } else {
          action = "conflict";
          status = "conflicted";
        }
      }
      const next: OperationObjectState = { ...state, subjectPublicId: toPublicId, status };
      await this.applyAndRecord(
        operations, changes, "fact", id, String(state.publicId), action,
        state, next, versionOf(state), scope,
      );
    }
  }

  private async retargetEvents(
    operations: EntityOperationRepository,
    changes: NewOperationChange[],
    before: Map<Id, OperationObjectState>,
    fromPublicId: string,
    toPublicId: string,
    scope: OperationScopeIds,
  ): Promise<void> {
    for (const [id, state] of before) {
      if (state.subjectPublicId !== fromPublicId) continue;
      const next: OperationObjectState = { ...state, subjectPublicId: toPublicId };
      await this.applyAndRecord(
        operations, changes, "event", id, String(state.publicId), "retarget",
        state, next, versionOf(state), scope,
      );
    }
  }

  private async migrateAliases(
    operations: EntityOperationRepository,
    changes: NewOperationChange[],
    before: Map<Id, OperationObjectState>,
    merged: Entity,
    canonical: Entity,
    input: MergeInput,
  ): Promise<void> {
    const canonicalNormalized = new Set(
      [...before.values()]
        .filter((a) => a.entityPublicId === canonical.publicId)
        .map((a) => String(a.normalizedAlias)),
    );
    for (const [id, state] of before) {
      if (state.entityPublicId !== merged.publicId) continue;
      const normalized = String(state.normalizedAlias);
      if (canonicalNormalized.has(normalized)) {
        await operations.deleteObject("alias", id);
        changes.push({
          targetType: "alias", targetId: id, targetPublicId: String(state.publicId),
          changeAction: "drop", beforeState: state, afterState: null,
          beforeVersion: null, afterVersion: null,
        });
        continue;
      }
      canonicalNormalized.add(normalized);
      const next: OperationObjectState = { ...state, entityPublicId: canonical.publicId };
      await this.applyAndRecord(
        operations, changes, "alias", id, String(state.publicId), "migrate",
        state, next, null, input,
      );
    }
    // Preserve the merged name as a merge-source alias on the canonical entity.
    // Aliases are namespace-unique: a third entity may already hold the name.
    const mergedName = normalizeEntityName(merged.canonicalName);
    const collision = await operations.findAliasStateByNormalized(input.namespaceId, mergedName);
    if (mergedName !== "" && mergedName !== normalizeEntityName(canonical.canonicalName) && collision === undefined) {
      const created = await operations.createAlias({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        entityId: canonical.id,
        alias: merged.canonicalName,
        normalizedAlias: mergedName,
        source: "merge",
      });
      changes.push({
        targetType: "alias", targetId: created.id, targetPublicId: String(created.state.publicId),
        changeAction: "create", beforeState: null, afterState: created.state,
        beforeVersion: null, afterVersion: null,
      });
    }
  }

  private async migrateSplitAliases(
    operations: EntityOperationRepository,
    changes: NewOperationChange[],
    before: Map<Id, OperationObjectState>,
    source: Entity,
    target: Entity,
  ): Promise<void> {
    const targetNormalized = new Set<string>();
    for (const [id, state] of before) {
      if (state.entityPublicId !== source.publicId) continue;
      const normalized = String(state.normalizedAlias);
      if (targetNormalized.has(normalized)) {
        await operations.deleteObject("alias", id);
        changes.push({
          targetType: "alias", targetId: id, targetPublicId: String(state.publicId),
          changeAction: "drop", beforeState: state, afterState: null,
          beforeVersion: null, afterVersion: null,
        });
        continue;
      }
      targetNormalized.add(normalized);
      const next: OperationObjectState = { ...state, entityPublicId: target.publicId };
      await this.applyAndRecord(
        operations, changes, "alias", id, String(state.publicId), "migrate",
        state, next, null, source,
      );
    }
  }

  private async retargetEvidence(
    operations: EntityOperationRepository,
    changes: NewOperationChange[],
    before: Map<Id, OperationObjectState>,
    fromPublicId: string,
    toPublicId: string,
    deprecatedRelations: Map<Id, Id>,
    scope: OperationScopeIds,
  ): Promise<void> {
    for (const [id, state] of before) {
      if (state.targetType === "entity" && state.targetPublicId === fromPublicId) {
        const next: OperationObjectState = { ...state, targetPublicId: toPublicId };
        await this.applyAndRecord(
          operations, changes, "evidence_link", id, String(state.evidencePublicId), "retarget",
          state, next, null, scope,
        );
      }
    }
    // Evidence on a deprecated duplicate relation follows the surviving relation.
    for (const [deprecatedId, survivorId] of deprecatedRelations) {
      const deprecated = await operations.loadState("relation", deprecatedId);
      const survivor = await operations.loadState("relation", survivorId);
      if (deprecated === undefined || survivor === undefined) continue;
      for (const [id, state] of before) {
        if (state.targetType !== "relation" || state.targetPublicId !== deprecated.publicId) continue;
        const next: OperationObjectState = { ...state, targetPublicId: survivor.publicId };
        await this.applyAndRecord(
          operations, changes, "evidence_link", id, String(state.evidencePublicId), "retarget",
          state, next, null, scope,
        );
      }
    }
  }

  private normalizeSelections(splits: SplitSelection[]): SplitSelection[] {
    if (splits.length === 0) {
      throw new AppError("invalid_argument", 400, "split requires at least one target");
    }
    const seen = new Set<string>();
    const result: SplitSelection[] = [];
    for (const selection of splits) {
      const normalized = normalizeEntityName(selection.name);
      if (normalized === "") {
        throw new AppError("invalid_argument", 400, "split name is empty");
      }
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      result.push({ ...selection, name: selection.name.trim() });
    }
    return result;
  }

  private async gatherMigrations(
    operations: EntityOperationRepository,
    input: SplitInput,
    source: Entity,
  ): Promise<{ relations: TargetState[]; facts: TargetState[]; events: TargetState[]; aliases: TargetState[] }> {
    const relations: TargetState[] = [];
    const facts: TargetState[] = [];
    const events: TargetState[] = [];
    const aliases: TargetState[] = [];
    // One object may move to exactly one target; the change log enforces it too.
    const claimed = new Set<string>();
    const claim = (type: string, publicId: string): void => {
      const key = `${type}:${publicId}`;
      if (claimed.has(key)) {
        throw new AppError("invalid_argument", 400, `${type} ${publicId} is selected for multiple split targets`);
      }
      claimed.add(key);
    };
    const allRelations = await operations.listRelationStatesByEntity(source.id);
    const allFacts = await operations.listFactStatesByEntity(source.id);
    const allEvents = await operations.listEventStatesByEntity(source.id);
    const allAliases = await operations.listAliasStatesByEntity(source.id);
    for (const selection of input.splits) {
      for (const publicId of selection.relations ?? []) {
        const hit = allRelations.find((r) => r.state.publicId === publicId);
        if (hit === undefined) throw new AppError("invalid_argument", 400, `relation ${publicId} does not belong to the source`);
        claim("relation", publicId);
        relations.push(hit);
      }
      for (const publicId of selection.facts ?? []) {
        const hit = allFacts.find((f) => f.state.publicId === publicId);
        if (hit === undefined) throw new AppError("invalid_argument", 400, `fact ${publicId} does not belong to the source`);
        claim("fact", publicId);
        facts.push(hit);
      }
      for (const publicId of selection.events ?? []) {
        const hit = allEvents.find((e) => e.state.publicId === publicId);
        if (hit === undefined) throw new AppError("invalid_argument", 400, `event ${publicId} does not belong to the source`);
        claim("event", publicId);
        events.push(hit);
      }
      for (const publicId of selection.aliases ?? []) {
        const hit = allAliases.find((a) => a.state.publicId === publicId);
        if (hit === undefined) throw new AppError("invalid_argument", 400, `alias ${publicId} does not belong to the source`);
        claim("alias", publicId);
        aliases.push(hit);
      }
    }
    return {
      relations: dedupeStates(relations),
      facts: dedupeStates(facts),
      events: dedupeStates(events),
      aliases: dedupeStates(aliases),
    };
  }

  private orderChanges(changes: EntityOperationChange[]): EntityOperationChange[] {
    const rank = new Map(TARGET_TYPE_LOCK_ORDER.map((type, index) => [type, index]));
    return [...changes].sort(
      (a, b) => (rank.get(a.targetType) ?? 0) - (rank.get(b.targetType) ?? 0) || a.targetId - b.targetId,
    );
  }

  private attemptChange(
    change: EntityOperationChange,
    action: ChangeAction,
    after: OperationObjectState | null,
    result: Record<string, unknown> | null,
  ): NewOperationChange {
    return {
      targetType: change.targetType,
      targetId: change.targetId,
      targetPublicId: change.targetPublicId,
      changeAction: action,
      beforeState: change.afterState,
      afterState: after,
      beforeVersion: change.afterVersion,
      afterVersion: versionOf(after),
      revertStatus: action === "conflict" ? "conflict" : "restored",
      revertResult: result,
    };
  }

  private async restoreObject(
    operations: EntityOperationRepository,
    change: EntityOperationChange,
  ): Promise<{ ok: true; after: OperationObjectState | null } | { ok: false; error: string }> {
    const name = `revert_${change.id}`;
    await operations.savepoint(name);
    try {
      let after: OperationObjectState | null;
      if (change.beforeState === null) {
        await operations.deleteObject(change.targetType, change.targetId);
        after = null;
      } else if (change.afterState === null) {
        await operations.insertObject(change.targetType, change.targetId, change.beforeState);
        after = (await operations.loadState(change.targetType, change.targetId)) ?? null;
      } else {
        const ok = await operations.applyState(
          change.targetType, change.targetId, change.beforeState, change.afterVersion,
        );
        if (!ok) {
          throw new AppError("conflict", 409, "version moved during restore");
        }
        after = (await operations.loadState(change.targetType, change.targetId)) ?? null;
      }
      await operations.releaseSavepoint(name);
      return { ok: true, after };
    } catch (error) {
      await operations.rollbackToSavepoint(name);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private resultOf(operation: EntityOperation, changes: NewOperationChange[] | EntityOperationChange[]): EntityOperationResult {
    const affected: AffectedChange[] = changes.map((change) => ({
      targetType: change.targetType,
      targetPublicId: change.targetPublicId,
      action: change.changeAction,
    }));
    const merged = changes.find((c) => c.targetType === "entity" && c.changeAction === "merge");
    const after = merged?.afterState;
    const canonicalPublicId =
      after !== null && after !== undefined && typeof after.mergedIntoPublicId === "string"
        ? after.mergedIntoPublicId
        : undefined;
    return {
      operationPublicId: operation.publicId,
      ...(canonicalPublicId === undefined ? {} : { canonicalPublicId }),
      affected,
    };
  }

  private revertSummaryOf(operation: EntityOperation): RevertResult {
    const summary = parseRevertSummary(operation.revertSummary);
    if (summary === undefined) {
      throw new AppError("internal_error", 500, "reverse operation is missing its revert summary");
    }
    return summary;
  }
}
