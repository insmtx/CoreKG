import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import { formatFactValue, type Fact, type FactValue } from "../domain/fact.js";
import type { Entity } from "../domain/entity.js";
import type { Visibility } from "../domain/status.js";
import type { GraphEvidenceView, GraphQueryRepository } from "./graph-query-ports.js";
import { factDeprecatedEvent, factProposedEvent, factUpdatedEvent } from "./knowledge-events.js";
import { assertNoRuleViolations } from "./ontology-validation.js";
import type { FactSnapshot } from "./graph-object-snapshot.js";
import type { KnowledgeTransactions, KnowledgeWriteScope, PublishRecordActorType } from "./knowledge-transactions.js";
import type {
  EntityRepository,
  FactConflict,
  FactPropertyRef,
  FactRepository,
  FactRevisionView,
  OntologyPort,
  Page,
  ReadScope,
  SourceCandidateItem,
  SourceCandidateReader,
} from "./ports.js";

export interface CreateFactInput {
  orgId: Id;
  namespaceId: Id;
  subjectId: Id;
  predicate: string;
  value: FactValue;
  validFrom?: Date;
  validTo?: Date | null;
  visibility?: Visibility;
  confidence?: number;
  createdBy: Id;
}

export interface UpdateFactInput {
  orgId: Id;
  namespaceId: Id;
  publicId: string;
  /** Optimistic-lock version the client last saw; mismatch is 409. */
  version: number;
  value?: FactValue;
  validFrom?: Date;
  validTo?: Date | null;
  visibility?: Visibility;
  confidence?: number;
  reason?: string;
  updatedBy: Id;
  actorType?: PublishRecordActorType;
}

export interface DeprecateFactInput {
  orgId: Id;
  namespaceId: Id;
  publicId: string;
  reason: string;
  version?: number;
  updatedBy: Id;
  actorType?: PublishRecordActorType;
}

/** Fact detail with evidence links and reverse candidate mappings (Task 2.4). */
export interface FactDetail {
  fact: Fact;
  evidence: GraphEvidenceView[];
  sourceCandidates: SourceCandidateItem[];
}

export class FactService {
  constructor(
    private readonly repo: FactRepository,
    private readonly entities: EntityRepository,
    private readonly ontology: OntologyPort,
    private readonly authority: GraphReadContextAuthority,
    private readonly transactions: KnowledgeTransactions,
    private readonly query: GraphQueryRepository,
    private readonly sourceCandidates?: SourceCandidateReader,
  ) {}

  async create(input: CreateFactInput): Promise<Fact> {
    const validFrom = input.validFrom ?? new Date();
    const validTo = input.validTo ?? null;
    if (validTo !== null && validTo.getTime() <= validFrom.getTime()) {
      throw new AppError("invalid_argument", 400, "valid_to must be after valid_from");
    }
    const subject = await this.subject(input.orgId, input.namespaceId, input.subjectId);
    const property = await this.resolveProperty(input.namespaceId, subject, input.predicate);
    await this.validateValue(input.namespaceId, subject, input.predicate, input.value, {
      subjectId: input.subjectId,
      validFrom,
      validTo,
    });

    // The row stays `proposed`; its initial revision is still change_kind
    // 'publish' (Task 1.4 ruling 3): the first snapshot of the object.
    return this.transactions.run(async (scope) => {
      const now = await scope.now();
      const fact = await scope.facts.insert({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subjectId: input.subjectId,
        predicate: input.predicate,
        effectiveOntologyVersionId: property.eovId,
        propertyKey: property.propertyKey,
        propertyId: property.propertyId,
        value: input.value,
        objectValue: formatFactValue(input.value),
        validFrom,
        validTo,
        recordedAt: now,
        visibility: input.visibility ?? "space",
        confidence: input.confidence ?? null,
        createdBy: input.createdBy,
        status: "proposed",
      });
      await scope.revisions.append({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "fact",
        targetId: fact.id,
        effectiveFrom: validFrom.toISOString(),
        effectiveTo: validTo === null ? null : validTo.toISOString(),
        value: input.value,
        changeKind: "publish",
        actorId: input.createdBy,
        eovId: property.eovId,
        reason: "",
        recordedAt: now.toISOString(),
      });
      // Creation is an outbox event too; curation publish later emits .published.
      await scope.publish(factProposedEvent(fact));
      return fact;
    });
  }

  /** Unfiltered subject lookup for write paths; read routes must use ctx reads. */
  async getForWrite(orgId: Id, publicId: string): Promise<Fact> {
    const fact = await this.repo.findByPublicId(orgId, publicId);
    if (fact === undefined) {
      throw new AppError("not_found", 404, "fact not found");
    }
    return fact;
  }

  async update(input: UpdateFactInput): Promise<Fact> {
    return this.transactions.run(async (scope) => {
      const locked = await this.lock(scope, input.orgId, input.namespaceId, input.publicId);
      if (locked.status === "deprecated") {
        throw new AppError("conflict_state", 409, "deprecated fact cannot be edited");
      }
      if (input.version !== locked.version) {
        throw new AppError("version_conflict", 409, "fact was modified; reload and retry");
      }
      const value = input.value ?? locked.value;
      const validFrom = input.validFrom ?? locked.validFrom;
      const validTo = input.validTo === undefined ? locked.validTo : input.validTo;
      if (validTo !== null && validTo.getTime() <= validFrom.getTime()) {
        throw new AppError("invalid_argument", 400, "valid_to must be after valid_from");
      }
      // Re-resolve against the current binding: the EOV may have moved since
      // the client loaded the fact.
      const subject = await this.subject(input.orgId, input.namespaceId, locked.subjectId);
      const property = await this.resolveProperty(input.namespaceId, subject, locked.predicate);
      await this.validateValue(input.namespaceId, subject, locked.predicate, value, {
        subjectId: locked.subjectId,
        validFrom,
        validTo,
        excludeFactId: locked.id,
        objectPublicId: locked.publicId,
      });

      const overlap = await scope.facts.findOverlapConflict({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        subjectId: locked.subjectId,
        predicate: locked.predicate,
        validFrom,
        validTo,
        objectType: value.type,
        objectValue: formatFactValue(value),
        excludeId: locked.id,
      });
      if (overlap !== undefined) {
        throw new AppError("fact_conflict", 409, `overlaps conflicting fact ${overlap.publicId}`);
      }

      const now = await scope.now();
      const before = await scope.snapshots.fact(input.orgId, locked.id);
      const updated = await scope.facts.update({
        id: locked.id,
        value,
        objectValue: formatFactValue(value),
        effectiveOntologyVersionId: property.eovId,
        propertyKey: property.propertyKey,
        propertyId: property.propertyId,
        validFrom,
        validTo,
        visibility: input.visibility ?? locked.visibility,
        confidence: input.confidence ?? locked.confidence,
        recordedAt: now,
        updatedBy: input.updatedBy,
      });
      if (updated === undefined) throw new AppError("not_found", 404, "fact not found");
      const after = await scope.snapshots.fact(input.orgId, updated.id);
      await this.appendAndPublish(
        scope, updated, "update", input.reason ?? "", input.updatedBy, now,
        before, after, input.actorType,
      );
      return updated;
    });
  }

  async deprecate(input: DeprecateFactInput): Promise<Fact> {
    return this.transactions.run(async (scope) => {
      const locked = await this.lock(scope, input.orgId, input.namespaceId, input.publicId);
      // State-idempotent: a repeated deprecate never appends twice.
      if (locked.status === "deprecated") return locked;
      if (input.version !== undefined && input.version !== locked.version) {
        throw new AppError("version_conflict", 409, "fact was modified; reload and retry");
      }
      const now = await scope.now();
      const before = await scope.snapshots.fact(input.orgId, locked.id);
      const updated = await scope.facts.setStatus({
        id: locked.id,
        status: "deprecated",
        recordedAt: now,
        updatedBy: input.updatedBy,
      });
      if (updated === undefined) throw new AppError("not_found", 404, "fact not found");
      const after = await scope.snapshots.fact(input.orgId, updated.id);
      await this.appendAndPublish(
        scope, updated, "deprecate", input.reason, input.updatedBy, now,
        before, after, input.actorType,
      );
      return updated;
    });
  }

  /**
   * Hard delete (Task 2.5): revisions, values and evidence links cascade with
   * the row. No fact.deleted contract exists, so nothing is emitted; the
   * `delete` record (before-snapshot only) is the audit trail.
   */
  async delete(input: {
    orgId: Id;
    namespaceId: Id;
    publicId: string;
    actorId: Id;
    actorType?: PublishRecordActorType;
    reason?: string;
  }): Promise<void> {
    await this.transactions.run(async (scope) => {
      const locked = await this.lock(scope, input.orgId, input.namespaceId, input.publicId);
      const before = await scope.snapshots.fact(input.orgId, locked.id);
      // Written before the row is removed so the bound EOV resolves from it.
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "fact",
        targetId: locked.id,
        targetPublicId: locked.publicId,
        version: locked.version,
        action: "delete",
        publishedBy: input.actorId,
        reason: input.reason ?? "",
        snapshotBefore: before,
        snapshotAfter: null,
        actorType: input.actorType,
      });
      await scope.deleteEvidenceLinks("fact", locked.id);
      await scope.facts.delete(locked.id);
    });
  }

  async get(ctx: AuthorizedGraphReadContext, publicId: string): Promise<FactDetail> {
    const readScope = this.readScope(ctx);
    const fact = await this.repo.findByPublicId(ctx.orgId, publicId, readScope);
    if (fact === undefined) throw new AppError("not_found", 404, "fact not found");
    const evidence = await this.query.evidenceFor({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      targets: [{ type: "fact", id: fact.id }],
      readFilter: readScope.readFilter,
      caller: ctx.caller,
    });
    return {
      fact,
      evidence,
      sourceCandidates:
        this.sourceCandidates === undefined
          ? []
          : await this.sourceCandidates.listSourceCandidates({
              orgId: ctx.orgId,
              namespaceId: ctx.namespaceId,
              targetType: "fact",
              targetPublicId: publicId,
            }),
    };
  }

  async revisions(
    ctx: AuthorizedGraphReadContext,
    publicId: string,
    input: { asOf?: Date; recordedAsOf?: Date },
  ): Promise<FactRevisionView[]> {
    const readScope = this.readScope(ctx);
    const fact = await this.repo.findByPublicId(ctx.orgId, publicId, readScope);
    if (fact === undefined) throw new AppError("not_found", 404, "fact not found");
    const page = await this.repo.listRevisions({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      factId: fact.id,
      subjectId: undefined,
      predicate: undefined,
      asOf: input.asOf,
      recordedAsOf: input.recordedAsOf,
      history: true,
      includeDeprecated: true,
      cursor: undefined,
      // shortcut: fixed 200-revision cap; paginate when histories exceed it.
      limit: 200,
      readFilter: readScope.readFilter,
      caller: ctx.caller,
    });
    return page.items.sort((a, b) => a.version - b.version);
  }

  async list(
    ctx: AuthorizedGraphReadContext,
    input: {
      subjectId?: Id;
      predicate?: string;
      asOf?: Date;
      includeDeprecated?: boolean;
      cursor?: string;
      limit?: number;
    },
  ): Promise<Page<Fact>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.list({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      subjectId: input.subjectId,
      predicate: input.predicate,
      asOf: input.asOf,
      includeDeprecated: input.includeDeprecated ?? false,
      cursor: input.cursor,
      limit: clamp(input.limit),
      readFilter,
      caller: ctx.caller,
    });
  }

  async listRevisions(
    ctx: AuthorizedGraphReadContext,
    input: {
      subjectId?: Id;
      predicate?: string;
      asOf?: Date;
      recordedAsOf?: Date;
      history?: boolean;
      includeDeprecated?: boolean;
      cursor?: string;
      limit?: number;
    },
  ): Promise<Page<FactRevisionView>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.listRevisions({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      factId: undefined,
      subjectId: input.subjectId,
      predicate: input.predicate,
      asOf: input.asOf,
      recordedAsOf: input.recordedAsOf,
      history: input.history ?? false,
      includeDeprecated: input.includeDeprecated ?? false,
      cursor: input.cursor,
      limit: clamp(input.limit),
      readFilter,
      caller: ctx.caller,
    });
  }

  async conflicts(
    ctx: AuthorizedGraphReadContext,
    input: { subjectId?: Id; limit?: number },
  ): Promise<FactConflict[]> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.listConflicts({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      subjectId: input.subjectId,
      limit: clamp(input.limit),
      readFilter,
      caller: ctx.caller,
    });
  }

  private readScope(ctx: AuthorizedGraphReadContext): ReadScope {
    return {
      namespaceId: ctx?.namespaceId ?? 0,
      readFilter: this.authority.verify(ctx, {
        orgId: ctx?.orgId ?? 0,
        namespaceId: ctx?.namespaceId ?? 0,
      }),
      caller: ctx.caller,
    };
  }

  private async subject(orgId: Id, namespaceId: Id, subjectId: Id): Promise<Entity> {
    const subject = await this.entities.findById(subjectId);
    if (
      subject === undefined ||
      subject.orgId !== orgId ||
      subject.namespaceId !== namespaceId
    ) {
      throw new AppError("not_found", 404, "entity not found");
    }
    return subject;
  }

  private async lock(
    scope: KnowledgeWriteScope,
    orgId: Id,
    namespaceId: Id,
    publicId: string,
  ): Promise<Fact> {
    const locked = await scope.facts.lockByPublicId(orgId, publicId);
    if (locked === undefined || locked.namespaceId !== namespaceId) {
      throw new AppError("not_found", 404, "fact not found");
    }
    return locked;
  }

  /** One shared timestamp for supersede + append + row update + outbox. */
  private async appendAndPublish(
    scope: KnowledgeWriteScope,
    fact: Fact,
    changeKind: "update" | "deprecate",
    reason: string,
    actorId: Id,
    now: Date,
    before: FactSnapshot | null,
    after: FactSnapshot | null,
    actorType?: PublishRecordActorType,
  ): Promise<void> {
    await scope.revisions.append({
      orgId: fact.orgId,
      namespaceId: fact.namespaceId,
      targetType: "fact",
      targetId: fact.id,
      effectiveFrom: fact.validFrom.toISOString(),
      effectiveTo: fact.validTo === null ? null : fact.validTo.toISOString(),
      value: fact.value,
      changeKind,
      actorId,
      eovId: fact.effectiveOntologyVersionId,
      reason,
      recordedAt: now.toISOString(),
    });
    await scope.publishRecord({
      orgId: fact.orgId,
      namespaceId: fact.namespaceId,
      targetType: "fact",
      targetId: fact.id,
      targetPublicId: fact.publicId,
      version: fact.version,
      action: changeKind,
      publishedBy: actorId,
      reason,
      snapshotBefore: before,
      snapshotAfter: after,
      actorType,
    });
    await scope.publish(
      changeKind === "deprecate" ? factDeprecatedEvent(fact) : factUpdatedEvent(fact, changeKind),
    );
  }

  /** §6.3: predicate must resolve in the bound EOV; fail closed. */
  private async resolveProperty(
    namespaceId: Id,
    subject: Entity,
    predicate: string,
  ): Promise<FactPropertyRef> {
    const key = await this.classKeyOf(namespaceId, subject);
    const property = await this.ontology.resolveFactProperty(namespaceId, key, predicate);
    if (property === undefined) {
      throw new AppError("unknown_predicate", 422, "predicate does not resolve in the bound ontology");
    }
    return property;
  }

  private async validateValue(
    namespaceId: Id,
    subject: Entity,
    predicate: string,
    value: FactValue,
    context: { subjectId: Id; validFrom: Date; validTo: Date | null; excludeFactId?: Id; objectPublicId?: string },
  ): Promise<void> {
    const key = await this.classKeyOf(namespaceId, subject);
    const validation = await this.ontology.validateFact({
      namespaceId,
      subjectClassKey: key,
      predicate,
      value,
      subjectId: context.subjectId,
      validFrom: context.validFrom,
      validTo: context.validTo,
      ...(context.excludeFactId === undefined ? {} : { excludeFactId: context.excludeFactId }),
    });
    assertNoRuleViolations(validation, context.objectPublicId);
    if (!validation.ok) {
      const error = validation.errors[0]!;
      throw new AppError(
        error.code === "type_mismatch" ? "type_mismatch" : "unknown_predicate",
        422,
        `fact rejected: ${error.code} on ${error.field}`,
      );
    }
  }

  /** Legacy rows without a stamped key re-resolve their class through the EOV. */
  private async classKeyOf(namespaceId: Id, subject: Entity): Promise<string> {
    const key =
      subject.classKey ??
      (await this.ontology.resolveClass(namespaceId, { classId: subject.classId }))?.classKey;
    if (key === undefined) {
      throw new AppError("unknown_predicate", 422, "subject class does not resolve in the bound ontology");
    }
    return key;
  }
}

function clamp(limit: number | undefined): number {
  if (limit === undefined) return 50;
  return Math.min(Math.max(limit, 1), 200);
}
