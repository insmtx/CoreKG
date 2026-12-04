import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { FactRepository, NewFact } from "../application/ports.js";
import type { Fact, FactValue } from "../domain/fact.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";

interface FactRow {
  id: string;
  public_id: string;
  org_id: string;
  space_id: string;
  subject_id: string;
  subject_public_id: string;
  predicate: string;
  object_type: string;
  object_value: string;
  valid_from: Date;
  valid_to: Date | null;
  recorded_at: Date;
  visibility: string;
  status: string;
  value_type: string;
  text_value: string | null;
  number_value: string | null;
  time_value: Date | null;
  bool_value: boolean | null;
}

const SELECT = sql`
  f.id, f.public_id, f.org_id, f.space_id, f.subject_id,
  e.public_id as subject_public_id,
  f.predicate, f.object_type, f.object_value, f.valid_from, f.valid_to,
  f.recorded_at, f.visibility, f.status,
  v.value_type, v.text_value, v.number_value, v.time_value, v.bool_value
`;

const FROM = sql`
  from facts f
  join fact_values v on v.fact_id = f.id
  join entities e on e.id = f.subject_id
`;

function toValue(row: FactRow): FactValue {
  switch (row.value_type) {
    case "string":
      return { type: "string", value: row.text_value ?? "" };
    case "number":
      return { type: "number", value: Number(row.number_value ?? 0) };
    case "time":
      return { type: "time", value: row.time_value ?? new Date(0) };
    case "bool":
      return { type: "bool", value: row.bool_value === true };
    default:
      throw new Error(`unknown fact value type: ${row.value_type}`);
  }
}

function toFact(row: FactRow): Fact {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    spaceId: Number(row.space_id),
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    predicate: row.predicate,
    value: toValue(row),
    validFrom: row.valid_from,
    validTo: row.valid_to,
    recordedAt: row.recorded_at,
    visibility: row.visibility as Visibility,
    status: row.status as KnowledgeStatus,
  };
}

function columns(value: FactValue): {
  text: string | null;
  number: number | null;
  time: Date | null;
  bool: boolean | null;
} {
  return {
    text: value.type === "string" ? value.value : null,
    number: value.type === "number" ? value.value : null,
    time: value.type === "time" ? value.value : null,
    bool: value.type === "bool" ? value.value : null,
  };
}

export class PostgresFactRepository implements FactRepository {
  constructor(private readonly db: Db) {}

  insert(input: NewFact): Promise<Fact> {
    const typed = columns(input.value);
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<FactRow>`
        with inserted as (
          insert into facts (
            public_id, org_id, space_id, subject_id, predicate, object_type,
            object_value, valid_from, valid_to, recorded_at, visibility,
            confidence, created_by, status
          )
          values (
            ${publicId}, ${input.orgId}, ${input.spaceId}, ${input.subjectId},
            ${input.predicate}, ${input.value.type}::varchar, ${input.objectValue}::text,
            ${input.validFrom}, ${input.validTo}, ${input.recordedAt},
            ${input.visibility}, ${input.confidence}, ${input.createdBy}, ${input.status}
          )
          on conflict (public_id) do nothing
          returning *
        ), stored_value as (
          insert into fact_values (fact_id, value_type, text_value, number_value, time_value, bool_value)
          select inserted.id, ${input.value.type}::varchar, ${typed.text}::text,
                 ${typed.number}::numeric, ${typed.time}::timestamptz, ${typed.bool}::boolean
          from inserted
          returning fact_id, value_type, text_value, number_value, time_value, bool_value
        )
        select ${SELECT}
        from inserted f
        join stored_value v on v.fact_id = f.id
        join entities e on e.id = f.subject_id
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toFact(row);
    });
  }

  async list(input: {
    orgId: Id;
    spaceId: Id;
    subjectId: Id | undefined;
    predicate: string | undefined;
    asOf: Date | undefined;
    cursor: string | undefined;
    limit: number;
  }): Promise<{ items: Fact[]; nextCursor: string | null }> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const result = await sql<FactRow>`
      select ${SELECT} ${FROM}
      where f.org_id = ${input.orgId}
        and f.space_id = ${input.spaceId}
        and f.status = 'published'
        ${input.subjectId === undefined ? sql`` : sql`and f.subject_id = ${input.subjectId}`}
        ${input.predicate === undefined ? sql`` : sql`and f.predicate = ${input.predicate}`}
        ${
          input.asOf === undefined
            ? sql``
            : sql`and f.valid_from <= ${input.asOf} and (f.valid_to is null or f.valid_to > ${input.asOf})`
        }
        ${cursorId === undefined ? sql`` : sql`and f.id < ${cursorId}`}
      order by f.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toFact);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(rows[rows.length - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }
}
