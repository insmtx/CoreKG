import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { EventRepository, NewEvent, ReadAcl } from "../application/ports.js";
import type { KnowledgeEvent } from "../domain/event.js";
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
}

const SELECT = sql`
  ev.id, ev.public_id, ev.org_id, ev.namespace_id as namespace_id,
  ev.event_type, ev.subject_id,
  e.public_id as subject_public_id, ev.effective_ontology_version_id,
  ev.occurred_at, ev.recorded_at,
  ev.properties, ev.confidence, ev.visibility, ev.status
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
            effective_ontology_version_id, occurred_at,
            properties, confidence, visibility, created_by, status
          )
          values (
            ${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.eventType},
            ${input.subjectId}, ${input.effectiveOntologyVersionId}, ${input.occurredAt},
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

  async list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    from: Date | undefined;
    to: Date | undefined;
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
        and ev.status = 'published'
        and ev.visibility = 'space'
        and ${input.readFilter.readableSql("entity", input.caller, "e")}
        ${input.subjectId === undefined ? sql`` : sql`and ev.subject_id = ${input.subjectId}`}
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
}
