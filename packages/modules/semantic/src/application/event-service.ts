import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { KnowledgeEvent } from "../domain/event.js";
import type { Visibility } from "../domain/status.js";
import type { GraphEvidenceView, GraphQueryRepository } from "./graph-query-ports.js";
import { eventCreatedEvent, eventDeprecatedEvent, eventUpdatedEvent } from "./knowledge-events.js";
import type { EventSnapshot } from "./graph-object-snapshot.js";
import type { KnowledgeTransactions, KnowledgeWriteScope, PublishRecordActorType } from "./knowledge-transactions.js";
import type {
  EntityRepository,
  EventRepository,
  EventRevisionView,
  OntologyPort,
  Page,
  ReadScope,
  SourceCandidateItem,
  SourceCandidateReader,
} from "./ports.js";

export interface CreateEventInput {
  orgId: Id;
  namespaceId: Id;
  eventType: string;
  subjectId: Id;
  occurredAt: Date;
  properties?: Record<string, unknown>;
  visibility?: Visibility;
  confidence?: number;
  createdBy: Id;
}

export interface UpdateEventInput {
  orgId: Id;
  namespaceId: Id;
  publicId: string;
  version: number;
  eventType?: string;
  occurredAt?: Date;
  properties?: Record<string, unknown>;
  visibility?: Visibility;
  confidence?: number;
  reason?: string;
  updatedBy: Id;
  actorType?: PublishRecordActorType;
}

export interface DeprecateEventInput {
  orgId: Id;
  namespaceId: Id;
  publicId: string;
  reason: string;
  version?: number;
  updatedBy: Id;
  actorType?: PublishRecordActorType;
}

/** Event detail with evidence links and reverse candidate mappings (Task 2.4). */
export interface EventDetail {
  event: KnowledgeEvent;
  evidence: GraphEvidenceView[];
  sourceCandidates: SourceCandidateItem[];
}

export class EventService {
  constructor(
    private readonly repo: EventRepository,
    private readonly entities: EntityRepository,
    private readonly ontology: OntologyPort,
    private readonly authority: GraphReadContextAuthority,
    private readonly transactions: KnowledgeTransactions,
    private readonly query: GraphQueryRepository,
    private readonly sourceCandidates?: SourceCandidateReader,
  ) {}

  async create(input: CreateEventInput): Promise<KnowledgeEvent> {
    const subject = await this.entities.findById(input.subjectId);
    if (
      subject === undefined ||
      subject.orgId !== input.orgId ||
      subject.namespaceId !== input.namespaceId
    ) {
      throw new AppError("not_found", 404, "entity not found");
    }
    // §6.3: events stamp the graph's current bound EOV; unbound fails closed.
    const eovId = await this.ontology.boundEovId(input.namespaceId);

    return this.transactions.run(async (scope) => {
      const now = await scope.now();
      const event = await scope.events.insert({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        eventType: input.eventType,
        subjectId: input.subjectId,
        effectiveOntologyVersionId: eovId,
        occurredAt: input.occurredAt,
        recordedAt: now,
        properties: input.properties ?? {},
        visibility: input.visibility ?? "space",
        confidence: input.confidence ?? null,
        createdBy: input.createdBy,
        status: "proposed",
      });
      await scope.revisions.append({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "event",
        targetId: event.id,
        effectiveFrom: input.occurredAt.toISOString(),
        effectiveTo: null,
        value: input.properties ?? {},
        changeKind: "publish",
        actorId: input.createdBy,
        eovId,
        reason: "",
        recordedAt: now.toISOString(),
      });
      // Creation is an outbox event too; curation publish later emits .published.
      await scope.publish(eventCreatedEvent(event));
      return event;
    });
  }

  /** Unfiltered subject lookup for write paths; read routes must use ctx reads. */
  async getForWrite(orgId: Id, publicId: string): Promise<KnowledgeEvent> {
    const event = await this.repo.findByPublicId(orgId, publicId);
    if (event === undefined) {
      throw new AppError("not_found", 404, "event not found");
    }
    return event;
  }

  async update(input: UpdateEventInput): Promise<KnowledgeEvent> {
    return this.transactions.run(async (scope) => {
      const locked = await this.lock(scope, input.orgId, input.namespaceId, input.publicId);
      if (locked.status === "deprecated") {
        throw new AppError("conflict_state", 409, "deprecated event cannot be edited");
      }
      if (input.version !== locked.version) {
        throw new AppError("version_conflict", 409, "event was modified; reload and retry");
      }
      const eovId = await this.ontology.boundEovId(input.namespaceId);
      const now = await scope.now();
      const before = await scope.snapshots.event(input.orgId, locked.id);
      const updated = await scope.events.update({
        id: locked.id,
        eventType: input.eventType ?? locked.eventType,
        effectiveOntologyVersionId: eovId,
        occurredAt: input.occurredAt ?? locked.occurredAt,
        properties: input.properties ?? locked.properties,
        visibility: input.visibility ?? locked.visibility,
        confidence: input.confidence ?? locked.confidence,
        recordedAt: now,
        updatedBy: input.updatedBy,
      });
      if (updated === undefined) throw new AppError("not_found", 404, "event not found");
      const after = await scope.snapshots.event(input.orgId, updated.id);
      await this.appendAndPublish(
        scope, updated, "update", input.reason ?? "", input.updatedBy, now,
        before, after, input.actorType,
      );
      return updated;
    });
  }

  async deprecate(input: DeprecateEventInput): Promise<KnowledgeEvent> {
    return this.transactions.run(async (scope) => {
      const locked = await this.lock(scope, input.orgId, input.namespaceId, input.publicId);
      if (locked.status === "deprecated") return locked;
      if (input.version !== undefined && input.version !== locked.version) {
        throw new AppError("version_conflict", 409, "event was modified; reload and retry");
      }
      const now = await scope.now();
      const before = await scope.snapshots.event(input.orgId, locked.id);
      const updated = await scope.events.setStatus({
        id: locked.id,
        status: "deprecated",
        recordedAt: now,
        updatedBy: input.updatedBy,
      });
      if (updated === undefined) throw new AppError("not_found", 404, "event not found");
      const after = await scope.snapshots.event(input.orgId, updated.id);
      await this.appendAndPublish(
        scope, updated, "deprecate", input.reason, input.updatedBy, now,
        before, after, input.actorType,
      );
      return updated;
    });
  }

  /**
   * Hard delete (Task 2.5): revisions and evidence links cascade with the row.
   * No event.deleted contract exists, so nothing is emitted; the `delete`
   * record (before-snapshot only) is the audit trail.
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
      const before = await scope.snapshots.event(input.orgId, locked.id);
      // Written before the row is removed so the bound EOV resolves from it.
      await scope.publishRecord({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        targetType: "event",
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
      await scope.deleteEvidenceLinks("event", locked.id);
      await scope.events.delete(locked.id);
    });
  }

  async get(ctx: AuthorizedGraphReadContext, publicId: string): Promise<EventDetail> {
    const readScope = this.readScope(ctx);
    const event = await this.repo.findByPublicId(ctx.orgId, publicId, readScope);
    if (event === undefined) throw new AppError("not_found", 404, "event not found");
    const evidence = await this.query.evidenceFor({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      targets: [{ type: "event", id: event.id }],
      readFilter: readScope.readFilter,
      caller: ctx.caller,
    });
    return {
      event,
      evidence,
      sourceCandidates:
        this.sourceCandidates === undefined
          ? []
          : await this.sourceCandidates.listSourceCandidates({
              orgId: ctx.orgId,
              namespaceId: ctx.namespaceId,
              targetType: "event",
              targetPublicId: publicId,
            }),
    };
  }

  async revisions(
    ctx: AuthorizedGraphReadContext,
    publicId: string,
    input: { asOf?: Date; recordedAsOf?: Date },
  ): Promise<EventRevisionView[]> {
    const readScope = this.readScope(ctx);
    const event = await this.repo.findByPublicId(ctx.orgId, publicId, readScope);
    if (event === undefined) throw new AppError("not_found", 404, "event not found");
    const page = await this.repo.listRevisions({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      eventId: event.id,
      subjectId: undefined,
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
      asOf?: Date;
      from?: Date;
      to?: Date;
      includeDeprecated?: boolean;
      cursor?: string;
      limit?: number;
    },
  ): Promise<Page<KnowledgeEvent>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.list({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      subjectId: input.subjectId,
      asOf: input.asOf,
      from: input.from,
      to: input.to,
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
      asOf?: Date;
      recordedAsOf?: Date;
      history?: boolean;
      includeDeprecated?: boolean;
      cursor?: string;
      limit?: number;
    },
  ): Promise<Page<EventRevisionView>> {
    const readFilter = this.authority.verify(ctx, {
      orgId: ctx?.orgId ?? 0,
      namespaceId: ctx?.namespaceId ?? 0,
    });
    return this.repo.listRevisions({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      eventId: undefined,
      subjectId: input.subjectId,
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

  private async lock(
    scope: KnowledgeWriteScope,
    orgId: Id,
    namespaceId: Id,
    publicId: string,
  ): Promise<KnowledgeEvent> {
    const locked = await scope.events.lockByPublicId(orgId, publicId);
    if (locked === undefined || locked.namespaceId !== namespaceId) {
      throw new AppError("not_found", 404, "event not found");
    }
    return locked;
  }

  private async appendAndPublish(
    scope: KnowledgeWriteScope,
    event: KnowledgeEvent,
    changeKind: "update" | "deprecate",
    reason: string,
    actorId: Id,
    now: Date,
    before: EventSnapshot | null,
    after: EventSnapshot | null,
    actorType?: PublishRecordActorType,
  ): Promise<void> {
    await scope.revisions.append({
      orgId: event.orgId,
      namespaceId: event.namespaceId,
      targetType: "event",
      targetId: event.id,
      effectiveFrom: event.occurredAt.toISOString(),
      effectiveTo: null,
      value: event.properties,
      changeKind,
      actorId,
      eovId: event.effectiveOntologyVersionId,
      reason,
      recordedAt: now.toISOString(),
    });
    await scope.publishRecord({
      orgId: event.orgId,
      namespaceId: event.namespaceId,
      targetType: "event",
      targetId: event.id,
      targetPublicId: event.publicId,
      version: event.version,
      action: changeKind,
      publishedBy: actorId,
      reason,
      snapshotBefore: before,
      snapshotAfter: after,
      actorType,
    });
    await scope.publish(
      changeKind === "deprecate"
        ? eventDeprecatedEvent(event)
        : eventUpdatedEvent(event, changeKind),
    );
  }
}

function clamp(limit: number | undefined): number {
  if (limit === undefined) return 50;
  return Math.min(Math.max(limit, 1), 200);
}
