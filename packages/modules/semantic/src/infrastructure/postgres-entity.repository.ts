import { sql } from "kysely";
import {
  AppError,
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type IdempotentOutboxWriter,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  EntityRepository,
  EntityTransactions,
  EntityWriteScope,
  KnowledgeStatusInput,
  NewAlias,
  NewEntity,
  ReadAcl,
  ReadScope,
} from "../application/ports.js";
import type { AliasSource, Entity, EntityAlias } from "../domain/entity.js";
import type { KnowledgeStatus, Visibility } from "../domain/status.js";
import { appendPublishRecord, createGraphObjectSnapshotReader, deleteEvidenceLinks } from "./postgres-publish-record.js";

interface EntityRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  class_id: string;
  class_key: string;
  class_name: string;
  canonical_name: string;
  normalized_name: string;
  properties: Record<string, unknown>;
  visibility: string;
  merged_into: string | null;
  merged_into_public_id: string | null;
  version: number;
  status: string;
  confidence: string | null;
  created_at: Date;
}

const SELECT = sql`
  e.id, e.public_id, e.org_id, e.namespace_id as namespace_id,
  e.class_id, coalesce(e.class_key, lower(c.name)) as class_key, c.name as class_name,
  e.canonical_name, e.normalized_name, e.properties, e.visibility, e.merged_into,
  m.public_id as merged_into_public_id, e.version, e.status, e.confidence, e.created_at
`;

const FROM = sql`
  from entities e
  join ontology_classes c on c.id = e.class_id
  left join entities m on m.id = e.merged_into
`;

function toEntity(row: EntityRow): Entity {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    classId: Number(row.class_id),
    classKey: row.class_key,
    className: row.class_name,
    canonicalName: row.canonical_name,
    normalizedName: row.normalized_name,
    properties: row.properties,
    visibility: row.visibility as Visibility,
    mergedInto: row.merged_into === null ? null : Number(row.merged_into),
    mergedIntoPublicId: row.merged_into_public_id,
    version: row.version,
    status: row.status as KnowledgeStatus,
    confidence: row.confidence === null ? null : Number(row.confidence),
    createdAt: row.created_at,
  };
}

interface AliasRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  entity_id: string;
  alias: string;
  normalized_alias: string;
  source: string;
  created_at: Date;
}

const ALIAS_SELECT = sql`
  a.id, a.public_id, a.org_id, a.namespace_id, a.entity_id,
  a.alias, a.normalized_alias, a.source, a.created_at
`;

function toAlias(row: AliasRow): EntityAlias {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    entityId: Number(row.entity_id),
    alias: row.alias,
    normalizedAlias: row.normalized_alias,
    source: row.source as AliasSource,
    createdAt: row.created_at,
  };
}

export class PostgresEntityRepository implements EntityRepository {
  constructor(private readonly db: Db) {}

  async findByNaturalKey(key: {
    namespaceId: Id;
    classId: Id;
    normalizedName: string;
  }): Promise<Entity | undefined> {
    const result = await sql<EntityRow>`
      select ${SELECT} ${FROM}
      where e.namespace_id = ${key.namespaceId}
        and e.class_id = ${key.classId}
        and e.normalized_name = ${key.normalizedName}
        and e.merged_into is null
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEntity(row);
  }

  async findById(id: Id): Promise<Entity | undefined> {
    const result = await sql<EntityRow>`
      select ${SELECT} ${FROM} where e.id = ${id}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEntity(row);
  }

  async findByPublicId(orgId: Id, publicId: string, read?: ReadScope): Promise<Entity | undefined> {
    const result = await sql<EntityRow>`
      select ${SELECT} ${FROM}
      where e.org_id = ${orgId} and e.public_id = ${publicId}
        ${
          read === undefined
            ? sql``
            : sql`and e.namespace_id = ${read.namespaceId}
                  and ${read.readFilter.readableSql("entity", read.caller, "e")}`
        }
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEntity(row);
  }

  async insert(input: NewEntity): Promise<Entity> {
    // `on conflict` accepts one target, so a public_id collision raises instead
    // of retrying. With 12 base62 chars that is negligible.
    // shortcut: one conflict target; revisit if public ids ever collide in bulk.
    const result = await sql<EntityRow>`
      with inserted as (
        insert into entities (
          public_id, org_id, namespace_id, class_id, class_key, effective_ontology_version_id,
          canonical_name, normalized_name,
          properties, visibility, confidence, created_by, status
        )
        values (
          ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.classId},
          ${input.classKey}, ${input.effectiveOntologyVersionId},
          ${input.canonicalName}, ${input.normalizedName}, ${input.properties},
          ${input.visibility}, ${input.confidence}, ${input.createdBy}, ${input.status}
        )
        on conflict (namespace_id, class_id, normalized_name) where merged_into is null
        do nothing
        returning *
      )
      select ${SELECT}
      from inserted e
      join ontology_classes c on c.id = e.class_id
      left join entities m on m.id = e.merged_into
    `.execute(this.db);
    const row = result.rows[0];
    if (row !== undefined) return toEntity(row);

    const existing = await this.findByNaturalKey({
      namespaceId: input.namespaceId,
      classId: input.classId,
      normalizedName: input.normalizedName,
    });
    if (existing === undefined) {
      throw new AppError("conflict", 409, "entity insert failed");
    }
    return existing;
  }

  async update(input: {
    id: Id;
    classId: Id;
    classKey: string;
    effectiveOntologyVersionId: Id;
    canonicalName: string;
    normalizedName: string;
    properties: Record<string, unknown>;
    visibility?: Visibility;
  }): Promise<Entity | undefined> {
    const result = await sql<EntityRow>`
      with updated as (
        update entities
        set class_id = ${input.classId},
            class_key = ${input.classKey},
            effective_ontology_version_id = ${input.effectiveOntologyVersionId},
            canonical_name = ${input.canonicalName},
            normalized_name = ${input.normalizedName},
            properties = ${input.properties},
            ${input.visibility === undefined ? sql`` : sql`visibility = ${input.visibility},`}
            version = version + 1,
            updated_at = now()
        where id = ${input.id} and merged_into is null
        returning id, public_id, org_id, namespace_id, class_id, class_key, canonical_name,
                  normalized_name, properties, visibility, merged_into, version, status, confidence,
                  created_at
      )
      select ${SELECT}
      from updated e
      join ontology_classes c on c.id = e.class_id
      left join entities m on m.id = e.merged_into
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEntity(row);
  }

  async setStatus(input: KnowledgeStatusInput): Promise<Entity | undefined> {
    // entities carries no recorded_at/updated_by columns; the status + version
    // bump is the whole transition (publish_record holds the audit detail).
    await sql`
      update entities set
        status = ${input.status},
        version = version + 1,
        updated_at = now()
      where id = ${input.id} and merged_into is null
    `.execute(this.db);
    return this.findById(input.id);
  }

  async list(input: {
    orgId: Id;
    namespaceId: Id;
    q: string | undefined;
    cursor: string | undefined;
    limit: number;
  } & ReadAcl): Promise<{ items: Entity[]; nextCursor: string | null }> {
    const cursorId = input.cursor === undefined ? undefined : Number(input.cursor);
    const result = await sql<EntityRow>`
      select ${SELECT} ${FROM}
      where e.org_id = ${input.orgId}
        and e.namespace_id = ${input.namespaceId}
        and e.status in ('active', 'published')
        and e.merged_into is null
        and ${input.readFilter.readableSql("entity", input.caller, "e")}
        ${input.q === undefined ? sql`` : sql`and e.canonical_name ilike ${`%${input.q}%`}`}
        ${cursorId === undefined ? sql`` : sql`and e.id < ${cursorId}`}
      order by e.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const rows = result.rows.slice(0, input.limit).map(toEntity);
    const nextCursor =
      result.rows.length > input.limit && rows.length > 0
        ? String(rows[rows.length - 1]!.id)
        : null;
    return { items: rows, nextCursor };
  }

  async listAliases(entityId: Id): Promise<EntityAlias[]> {
    const result = await sql<AliasRow>`
      select ${ALIAS_SELECT} from entity_aliases a
      where a.entity_id = ${entityId}
      order by a.id
    `.execute(this.db);
    return result.rows.map(toAlias);
  }

  async findAliasByPublicId(orgId: Id, publicId: string): Promise<EntityAlias | undefined> {
    const result = await sql<AliasRow>`
      select ${ALIAS_SELECT} from entity_aliases a
      where a.org_id = ${orgId} and a.public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toAlias(row);
  }

  async findAliasByNormalized(namespaceId: Id, normalizedAlias: string): Promise<EntityAlias | undefined> {
    const result = await sql<AliasRow>`
      select ${ALIAS_SELECT} from entity_aliases a
      where a.namespace_id = ${namespaceId} and a.normalized_alias = ${normalizedAlias}
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toAlias(row);
  }

  async insertAlias(input: NewAlias): Promise<EntityAlias | undefined> {
    // The namespace-unique normalized alias is the conflict target.
    // shortcut: public_id collision raises instead of withPublicIdRetry (negligible
    // at 12 base62 chars, same convention as entity insert); revisit if inserts gain retry.
    const result = await sql<AliasRow>`
      insert into entity_aliases (
        public_id, org_id, namespace_id, entity_id, alias, normalized_alias, source
      )
      values (
        ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.entityId},
        ${input.alias}, ${input.normalizedAlias}, ${input.source}
      )
      on conflict (namespace_id, normalized_alias) do nothing
      returning id, public_id, org_id, namespace_id, entity_id,
        alias, normalized_alias, source, created_at
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toAlias(row);
  }

  async deleteAlias(id: Id): Promise<boolean> {
    const result = await sql<{ id: string }>`
      delete from entity_aliases where id = ${id} returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async lockByPublicId(orgId: Id, publicId: string): Promise<Entity | undefined> {
    const result = await sql<EntityRow>`
      select ${SELECT} ${FROM}
      where e.org_id = ${orgId} and e.public_id = ${publicId}
      for update of e
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toEntity(row);
  }

  async countReferences(id: Id): Promise<{
    relations: number;
    facts: number;
    events: number;
    mergedInto: number;
    resolutionCandidates: number;
    merges: number;
    splits: number;
  }> {
    const result = await sql<{
      relations: string;
      facts: string;
      events: string;
      merged_into: string;
      resolution_candidates: string;
      merges: string;
      splits: string;
    }>`
      select
        (select count(*) from relations where subject_id = ${id} or object_id = ${id}) as relations,
        (select count(*) from facts where subject_id = ${id}) as facts,
        (select count(*) from events where subject_id = ${id}) as events,
        (select count(*) from entities where merged_into = ${id}) as merged_into,
        (select count(*) from resolution_candidates where entity_a = ${id} or entity_b = ${id}) as resolution_candidates,
        (select count(*) from entity_merges where canonical_id = ${id} or merged_id = ${id}) as merges,
        (select count(*) from entity_splits where source_entity_id = ${id}) as splits
    `.execute(this.db);
    const row = result.rows[0]!;
    return {
      relations: Number(row.relations),
      facts: Number(row.facts),
      events: Number(row.events),
      mergedInto: Number(row.merged_into),
      resolutionCandidates: Number(row.resolution_candidates),
      merges: Number(row.merges),
      splits: Number(row.splits),
    };
  }

  async delete(id: Id): Promise<boolean> {
    await sql`delete from entity_aliases where entity_id = ${id}`.execute(this.db);
    const result = await sql<{ id: string }>`
      delete from entities where id = ${id} returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }
}

/** Entity writes and their outbox events share one transaction (§6.6/§6.7). */
export class PostgresEntityTransactions implements EntityTransactions {
  constructor(
    private readonly db: Db,
    private readonly outbox: IdempotentOutboxWriter = new PostgresOutboxWriter(),
  ) {}

  run<T>(fn: (scope: EntityWriteScope) => Promise<T>): Promise<T> {
    return withTransaction(this.db, (trx) =>
      fn({
        entities: new PostgresEntityRepository(trx),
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
