import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  EventRepository,
  EventRevisionQuery,
  EventRevisionView,
  EventUpdateInput,
  KnowledgeStatusInput,
  NewEvent,
  ReadAcl,
  ReadScope,
} from "../application/ports.js";
import type { KnowledgeEvent } from "../domain/event.js";
import type { RevisionChangeKind } from "../domain/revisions.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";

interface EventRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  event_type: string;
  subject_id: string;
  subject_public_id: string;
  effective_ontology_version_id: string | null;
  occurred_at: Date;
  recorded_at: Date;
  properties: Record<string, unknown>;
  confidence: string | null;
  visibility: string;
  status: string;
  version: number;
}

const SELECT = sql`
  ev.id, ev.public_id, ev.org_id, ev.namespace_id as namespace_id,
  ev.event_type, ev.subject_id,
  e.public_id as subject_public_id, ev.effective_ontology_version_id,
  ev.occurred_at, ev.recorded_at,
  ev.properties, ev.confidence, ev.visibility, ev.status, ev.version
`;

const FROM = sql`
  from events ev
  join entities e on e.id = ev.subject_id
`;

function toEvent(row: EventRow): KnowledgeEvent {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    eventType: row.event_type,
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    occurredAt: row.occurred_at,
    recordedAt: row.recorded_at,
    properties: row.properties,
    confidence: row.confidence === null ? null : Number(row.confidence),
    visibility: row.visibility as Visibility,
    status: row.status as KnowledgeStatus,
    version: row.version,
  };
}

interface RevisionRow {
  id: string;
  event_id: string;
  event_public_id: string;
  org_id: string;
  namespace_id: string;
  event_type: string;
  subject_id: string;
  subject_public_id: string;
  effective_ontology_version_id: string | null;
  occurred_at: Date;
  properties: Record<string, unknown>;
  visibility: string;
  status: string;
  confidence: string | null;
  version: number;
  change_kind: string;
  actor_public_id: string | null;
  reason: string;
  recorded_at: Date;
  superseded_at: Date | null;
}

function toRevisionView(row: RevisionRow): EventRevisionView {
  return {
    eventId: Number(row.event_id),
    eventPublicId: row.event_public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    eventType: row.event_type,
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    occurredAt: row.occurred_at,
    properties: row.properties,
    visibility: row.visibility as Visibility,
    status: row.status as KnowledgeStatus,
    confidence: row.confidence === null ? null : Number(row.confidence),
    version: row.version,
    changeKind: row.change_kind as RevisionChangeKind,
    actorPublicId: row.actor_public_id,
    reason: row.reason,
    recordedAt: row.recorded_at,
    supersededAt: row.superseded_at,
  };
}

export class PostgresEventRepository implements EventRepository {
  constructor(private readonly db: Db) {}

  insert(input: NewEvent): Promise<KnowledgeEvent> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<EventRow>`
        with inserted as (
          insert into events (
            public_id, org_id, namespace_id, event_type, subject_id,
            effective_ontology_version_id, occurred_at, recorded_at,
            properties, confidence, visibility, created_by, status
          )
          values (
            ${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.eventType},
            ${input.subjectId}, ${input.effectiveOntologyVersionId}, ${input.occurredAt},
            ${input.recordedAt},
            ${input.properties},
            ${input.confidence}, ${input.visibility}, ${input.createdBy}, ${input.status}
          )
          on conflict (public_id) do nothing
          returning *
        )
        select ${SELECT}
        from inserted ev
        join entities e on e.id = ev.subject_id
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toEvent(row);
    });
  }

  async findByPublicId(
    orgId: Id,
    publicId: string,
    read?: ReadScope,
  ): Promise<KnowledgeEvent | undefined> {
    const result = await sql<EventRow>`
      select ${SELECT} ${FROM}
      where ev.org_id = ${orgId} and ev.public_id = ${publicId}
      ${
        read === undefined
          ? sql``
          : sql`and ev.namespace_id = ${read.namespaceId}
                and ev.visibility = 'space'
                and ${read.readFilter.readableSql("entity", read.caller, "e")}`
      }
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEvent(row);
  }

  async lockByPublicId(orgId: Id, publicId: string): Promise<KnowledgeEvent | undefined> {
    const result = await sql<EventRow>`
      select ${SELECT} ${FROM}
      where ev.org_id = ${orgId} and ev.public_id = ${publicId}
      for update of ev
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEvent(row);
  }

  async update(input: EventUpdateInput): Promise<KnowledgeEvent | undefined> {
    await sql`
      update events set
        event_type = ${input.eventType},
        effective_ontology_version_id = ${input.effectiveOntologyVersionId},
        occurred_at = ${input.occurredAt},
        properties = ${input.properties},
        visibility = ${input.visibility},
        confidence = ${input.confidence},
        recorded_at = ${input.recordedAt},
        updated_by = ${input.updatedBy},
        version = version + 1,
        updated_at = now()
      where id = ${input.id}
    `.execute(this.db);
    return this.findById(input.id);
  }

  async setStatus(input: KnowledgeStatusInput): Promise<KnowledgeEvent | undefined> {
    await sql`
      update events set
        status = ${input.status},
        recorded_at = ${input.recordedAt},
        updated_by = ${input.updatedBy},
        version = version + 1,
        updated_at = now()
      where id = ${input.id}
    `.execute(this.db);
    return this.findById(input.id);
  }

  private async findById(id: Id): Promise<KnowledgeEvent | undefined> {
    const result = await sql<EventRow>`
      select ${SELECT} ${FROM} where ev.id = ${id}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEvent(row);
  }

  async list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    asOf: Date | undefined;
    from: Date | undefined;
    to: Date | undefined;
    includeDeprecated: boolean;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<{ items: KnowledgeEvent[]; nextCursor: string | null }> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    // Events carry no ResourceType of their own: restricted events stay hidden
    // and the subject entity's ACL decides visibility of the rest.
    const result = await sql<EventRow>`
      select ${SELECT} ${FROM}
      where ev.org_id = ${input.orgId}
        and ev.namespace_id = ${input.namespaceId}
        and ev.status ${input.includeDeprecated ? sql`in ('published', 'deprecated', 'conflicted')` : sql`= 'published'`}
        and ev.visibility = 'space'
        and ${input.readFilter.readableSql("entity", input.caller, "e")}
        ${input.subjectId === undefined ? sql`` : sql`and ev.subject_id = ${input.subjectId}`}
        ${input.asOf === undefined ? sql`` : sql`and ev.occurred_at <= ${input.asOf}`}
        ${input.from === undefined ? sql`` : sql`and ev.occurred_at >= ${input.from}`}
        ${input.to === undefined ? sql`` : sql`and ev.occurred_at < ${input.to}`}
        ${cursorId === undefined ? sql`` : sql`and ev.id < ${cursorId}`}
      order by ev.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toEvent);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(rows[rows.length - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async listRevisions(
    input: EventRevisionQuery & ReadAcl,
  ): Promise<{ items: EventRevisionView[]; nextCursor: string | null }> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const recorded =
      input.recordedAsOf !== undefined
        ? sql`and r.recorded_at <= ${input.recordedAsOf}
              and (r.superseded_at is null or r.superseded_at > ${input.recordedAsOf})`
        : input.history
          ? sql``
          : sql`and r.superseded_at is null`;
    // At a past cognition the status is the one the revision itself carried
    // (derived from change_kind), not today's row status; visibility,
    // confidence and ACL stay on the current parent. Publication is
    // monotonic: a parent that never reached a formal status was never
    // published, so its revisions report the parent's draft status and the
    // collection gate excludes them. Without recorded_as_of the view reports
    // the current status of the parent row.
    // shortcut: a draft later published reports 'published' even at cognitions
    // before its publication; exact publish-time tracking needs a formal-status
    // revision marker, upgrade when publish records carry status transitions.
    const status =
      input.recordedAsOf === undefined
        ? sql`ev.status`
        : sql`case when ev.status in ('published', 'deprecated', 'conflicted')
                then case r.change_kind
                  when 'deprecate' then 'deprecated'
                  when 'conflict_mark' then 'conflicted'
                  else 'published'
                end
                else ev.status
              end`;
    const result = await sql<RevisionRow>`
      select r.id, r.event_id, ev.public_id as event_public_id,
             r.org_id, r.namespace_id, r.event_type, r.subject_id,
             e.public_id as subject_public_id, r.effective_ontology_version_id,
             r.occurred_at, r.properties,
             ev.visibility, ${status} as status, ev.confidence,
             r.version, r.change_kind, u.public_id as actor_public_id, r.reason,
             r.recorded_at, r.superseded_at
      from event_revisions r
      join events ev on ev.id = r.event_id
      join entities e on e.id = r.subject_id
      left join users u on u.id = r.changed_by
      where r.org_id = ${input.orgId}
        and r.namespace_id = ${input.namespaceId}
        and ev.visibility = 'space'
        and ${input.readFilter.readableSql("entity", input.caller, "e")}
        ${
          input.eventId === undefined
            ? sql`and ${status} ${input.includeDeprecated ? sql`in ('published', 'deprecated', 'conflicted')` : sql`= 'published'`}`
            : sql``
        }
        ${input.eventId === undefined ? sql`` : sql`and r.event_id = ${input.eventId}`}
        ${input.subjectId === undefined ? sql`` : sql`and r.subject_id = ${input.subjectId}`}
        ${input.asOf === undefined ? sql`` : sql`and r.occurred_at <= ${input.asOf}`}
        ${recorded}
        ${cursorId === undefined ? sql`` : sql`and r.id < ${cursorId}`}
      order by r.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toRevisionView);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(result.rows[input.limit - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async delete(id: Id): Promise<boolean> {
    await sql`delete from event_revisions where event_id = ${id}`.execute(this.db);
    const result = await sql<{ id: string }>`
      delete from events where id = ${id} returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }
}
