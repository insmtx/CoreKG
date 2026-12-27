import { sql, type RawBuilder } from "kysely";
import {
  PostgresOutboxWriter,
  withPublicIdRetry,
  withTransaction,
  type Db,
  type IdempotentOutboxWriter,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  KnowledgeStatusInput,
  NewRelation,
  ReadAcl,
  ReadScope,
  RelationRepository,
  RelationTransactions,
  RelationWriteScope,
} from "../application/ports.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import type { Relation } from "../domain/relation.js";
import { appendPublishRecord, createGraphObjectSnapshotReader, deleteEvidenceLinks } from "./postgres-publish-record.js";

interface RelationRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  subject_id: string;
  subject_public_id: string;
  relation_type_id: string;
  relation_type_name: string;
  object_id: string;
  object_public_id: string;
  properties: Record<string, unknown>;
  valid_from: Date;
  valid_to: Date | null;
  visibility: string;
  version: number;
  status: string;
}

const SELECT = sql`
  r.id, r.public_id, r.org_id, r.namespace_id as namespace_id,
  r.subject_id,
  s.public_id as subject_public_id,
  r.relation_type_id, tr.name as relation_type_name,
  r.object_id, o.public_id as object_public_id,
  r.properties, r.valid_from, r.valid_to, r.visibility, r.version, r.status
`;

const FROM = sql`
  from relations r
  join entities s on s.id = r.subject_id
  join entities o on o.id = r.object_id
  join ontology_relations tr on tr.id = r.relation_type_id
`;

function toRelation(row: RelationRow): Relation {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    subjectId: Number(row.subject_id),
    subjectPublicId: row.subject_public_id,
    relationTypeId: Number(row.relation_type_id),
    relationTypeName: row.relation_type_name,
    objectId: Number(row.object_id),
    objectPublicId: row.object_public_id,
    properties: row.properties,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    visibility: row.visibility as Visibility,
    version: row.version,
    status: row.status as KnowledgeStatus,
  };
}

export class PostgresRelationRepository implements RelationRepository {
  constructor(private readonly db: Db) {}

  insert(input: NewRelation): Promise<Relation> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<RelationRow>`
        with inserted as (
          insert into relations (
            public_id, org_id, namespace_id, subject_id, relation_type_id, relation_key,
            effective_ontology_version_id, object_id,
            properties, valid_from, valid_to, visibility, confidence, created_by, status
          )
          values (
            ${publicId}, ${input.orgId}, ${input.namespaceId}, ${input.subjectId},
            ${input.relationTypeId}, ${input.relationKey}, ${input.effectiveOntologyVersionId},
            ${input.objectId}, ${input.properties},
            ${input.validFrom}, ${input.validTo}, ${input.visibility},
            ${input.confidence}, ${input.createdBy}, ${input.status}
          )
          on conflict (public_id) do nothing
          returning *
        )
        select ${SELECT}
        from inserted r
        join entities s on s.id = r.subject_id
        join entities o on o.id = r.object_id
        join ontology_relations tr on tr.id = r.relation_type_id
      `.execute(this.db);
      const row = result.rows[0];
      return row === undefined ? undefined : toRelation(row);
    });
  }

  async existsTriple(input: {
    namespaceId: Id;
    relationTypeId: Id;
    subjectId: Id;
    objectId: Id;
  }): Promise<boolean> {
    const result = await sql<{ found: number }>`
      select 1 as found
      from relations
      where namespace_id = ${input.namespaceId}
        and relation_type_id = ${input.relationTypeId}
        and subject_id = ${input.subjectId}
        and object_id = ${input.objectId}
      limit 1
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async findByPublicId(orgId: Id, publicId: string, read?: ReadScope): Promise<Relation | undefined> {
    const result = await sql<RelationRow>`
      select ${SELECT} ${FROM}
      where r.org_id = ${orgId} and r.public_id = ${publicId}
        ${
          read === undefined
            ? sql``
            : sql`and r.namespace_id = ${read.namespaceId}
                  and ${read.readFilter.readableSql("relation", read.caller, "r")}`
        }
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRelation(row);
  }

  async update(input: {
    id: Id;
    relationTypeId: Id;
    relationKey: string;
    effectiveOntologyVersionId: Id;
    properties: Record<string, unknown>;
    validFrom: Date;
    validTo: Date | null;
    visibility?: Visibility;
  }): Promise<Relation | undefined> {
    const result = await sql<RelationRow>`
      with updated as (
        update relations
        set relation_type_id = ${input.relationTypeId},
            relation_key = ${input.relationKey},
            effective_ontology_version_id = ${input.effectiveOntologyVersionId},
            properties = ${input.properties},
            valid_from = ${input.validFrom},
            valid_to = ${input.validTo},
            ${input.visibility === undefined ? sql`` : sql`visibility = ${input.visibility},`}
            version = version + 1,
            updated_at = now()
        where id = ${input.id}
        returning id, public_id, org_id, namespace_id, subject_id, relation_type_id,
                  object_id, properties, valid_from, valid_to, visibility, version, status
      )
      select ${SELECT}
      from updated r
      join entities s on s.id = r.subject_id
      join entities o on o.id = r.object_id
      join ontology_relations tr on tr.id = r.relation_type_id
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRelation(row);
  }

  async setStatus(input: KnowledgeStatusInput): Promise<Relation | undefined> {
    // relations carries no recorded_at/updated_by columns; publish_record holds
    // the audit detail, the row only needs the status + version bump.
    await sql`
      update relations set
        status = ${input.status},
        version = version + 1,
        updated_at = now()
      where id = ${input.id}
    `.execute(this.db);
    return this.findById(input.id);
  }

  async listTouching(input: { namespaceId: Id; entityId: Id }): Promise<Relation[]> {
    const result = await sql<RelationRow>`
      select ${SELECT} ${FROM}
      where r.namespace_id = ${input.namespaceId}
        and r.status = 'published'
        and s.status in ('active', 'published')
        and o.status in ('active', 'published')
        and (r.subject_id = ${input.entityId} or r.object_id = ${input.entityId})
      order by r.public_id
    `.execute(this.db);
    return result.rows.map(toRelation);
  }

  private async findById(id: Id): Promise<Relation | undefined> {
    const result = await sql<RelationRow>`
      select ${SELECT} ${FROM} where r.id = ${id}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRelation(row);
  }

  async list(input: {
    orgId: Id;
    namespaceId: Id;
    subjectId: Id | undefined;
    asOf: Date | undefined;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<{ items: Relation[]; nextCursor: string | null }> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const endpointReadable = (idRef: RawBuilder<unknown>) => sql`
      exists (
        select 1 from entities e
        where e.id = ${idRef}
          and ${input.readFilter.readableSql("entity", input.caller, "e")}
      )
    `;
    const result = await sql<RelationRow>`
      select ${SELECT} ${FROM}
      where r.org_id = ${input.orgId}
        and r.namespace_id = ${input.namespaceId}
        and r.status = 'published'
        and ${input.readFilter.readableSql("relation", input.caller, "r")}
        and ${endpointReadable(sql`r.subject_id`)}
        and ${endpointReadable(sql`r.object_id`)}
        ${input.subjectId === undefined ? sql`` : sql`and r.subject_id = ${input.subjectId}`}
        ${
          input.asOf === undefined
            ? sql``
            : sql`and r.valid_from <= ${input.asOf} and (r.valid_to is null or r.valid_to > ${input.asOf})`
        }
        ${cursorId === undefined ? sql`` : sql`and r.id < ${cursorId}`}
      order by r.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toRelation);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(rows[rows.length - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async lockByPublicId(orgId: Id, publicId: string): Promise<Relation | undefined> {
    const result = await sql<RelationRow>`
      select ${SELECT} ${FROM}
      where r.org_id = ${orgId} and r.public_id = ${publicId}
      for update of r
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRelation(row);
  }

  async delete(id: Id): Promise<boolean> {
    const result = await sql<{ id: string }>`
      delete from relations where id = ${id} returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }
}

/** Relation writes and their outbox events share one transaction (§6.6/§6.7). */
export class PostgresRelationTransactions implements RelationTransactions {
  constructor(
    private readonly db: Db,
    private readonly outbox: IdempotentOutboxWriter = new PostgresOutboxWriter(),
  ) {}

  run<T>(fn: (scope: RelationWriteScope) => Promise<T>): Promise<T> {
    return withTransaction(this.db, (trx) =>
      fn({
        relations: new PostgresRelationRepository(trx),
        publish: (event) => this.outbox.appendIdempotent(trx, event),
        publishRecord: async (input) => {
          await appendPublishRecord(trx, input);
        },
        snapshots: createGraphObjectSnapshotReader(trx),
        deleteEvidenceLinks: (targetType, targetId) => deleteEvidenceLinks(trx, targetType, targetId),
      }),
    );
  }
}
