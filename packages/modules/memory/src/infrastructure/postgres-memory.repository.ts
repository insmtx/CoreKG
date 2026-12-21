import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { SensitivityLevel } from "@corekg/permission";
import {
  CONFLICT_SIMILARITY_TRGM,
  type DataClass,
  type MemoryItem,
  type MemoryScopeType,
  type MemoryStatus,
  type MemoryType,
} from "../domain/memory.js";
import type {
  ConflictQuery,
  CurrentMemoryPatch,
  Executor,
  ListMemoryInput,
  MemoryRepository,
  MemoryScopeIdentity,
  NewMemoryItem,
  NewMemoryVersion,
  RecallMemoryInput,
  Trx,
} from "../application/ports.js";

export interface ItemRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  scope_type: MemoryScopeType;
  subject_user_id: string | null;
  subject_agent_id: string | null;
  memory_type: MemoryType;
  content: string;
  structured: unknown;
  content_hash: string;
  importance: string;
  confidence: string;
  sensitivity: SensitivityLevel;
  provenance: unknown;
  current_version_id: string | null;
  superseded_by_id: string | null;
  valid_from: Date | null;
  valid_to: Date | null;
  last_accessed_at: Date | null;
  access_count: number;
  expires_at: Date | null;
  retention_class: DataClass;
  status: MemoryStatus;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const num = (value: string | null): number | null => (value === null ? null : Number(value));

export const itemOf = (row: ItemRow): MemoryItem => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  scopeType: row.scope_type,
  subjectUserId: num(row.subject_user_id),
  subjectAgentId: num(row.subject_agent_id),
  memoryType: row.memory_type,
  content: row.content,
  contentHash: row.content_hash,
  structured: (row.structured ?? {}) as Record<string, unknown>,
  importance: Number(row.importance),
  confidence: Number(row.confidence),
  sensitivity: row.sensitivity,
  provenance: (row.provenance ?? {}) as Record<string, unknown>,
  currentVersionId: num(row.current_version_id),
  supersededById: num(row.superseded_by_id),
  validFrom: row.valid_from,
  validTo: row.valid_to,
  lastAccessedAt: row.last_accessed_at,
  accessCount: row.access_count,
  expiresAt: row.expires_at,
  retentionClass: row.retention_class,
  status: row.status,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const ITEM_COLUMNS = `
  id, public_id, org_id, namespace_id, scope_type, subject_user_id, subject_agent_id,
  memory_type, content, structured, content_hash, importance, confidence, sensitivity,
  provenance, current_version_id, superseded_by_id, valid_from, valid_to,
  last_accessed_at, access_count, expires_at, retention_class, status,
  created_by, created_at, updated_at`;

const scopeMatch = (orgId: number, scope: MemoryScopeIdentity) => sql`
  org_id = ${orgId} and scope_type = ${scope.scopeType} and namespace_id = ${scope.namespaceId}
  and subject_user_id is not distinct from ${scope.subjectUserId}
  and subject_agent_id is not distinct from ${scope.subjectAgentId}`;

const scopeAny = (scopes: MemoryScopeIdentity[]) =>
  sql.join(scopes.map((s) => sql`(scope_type = ${s.scopeType} and namespace_id = ${s.namespaceId}
    and subject_user_id is not distinct from ${s.subjectUserId}
    and subject_agent_id is not distinct from ${s.subjectAgentId})`), sql` or `);

export class PostgresMemoryRepository implements MemoryRepository {
  constructor(readonly db: Db) {}

  async lockWrite(trx: Trx, input: { orgId: number; scope: MemoryScopeIdentity; contentHash: string }): Promise<void> {
    const key = [
      input.orgId,
      input.scope.scopeType,
      input.scope.namespaceId,
      input.scope.subjectUserId ?? "",
      input.scope.subjectAgentId ?? "",
      input.contentHash,
    ].join(":");
    await sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`.execute(trx);
  }

  async findActiveByHash(
    executor: Executor,
    input: { orgId: number; scope: MemoryScopeIdentity; contentHash: string },
  ): Promise<MemoryItem | null> {
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where ${scopeMatch(input.orgId, input.scope)}
        and content_hash = ${input.contentHash} and status = 'active'
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : itemOf(rows.rows[0]);
  }

  /**
   * shortcut: trigram-only conflict detection (design §10.2 vector branch needs
   * embedding profiles); upgrade by injecting a vector-backed MemoryConflictPort
   * when the recall pipeline computes embeddings (Task 6).
   */
  async findSimilarConflict(executor: Executor, input: ConflictQuery): Promise<MemoryItem | null> {
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where ${scopeMatch(input.orgId, input.scope)}
        and memory_type = ${input.memoryType} and status = 'active'
        and similarity(content, ${input.content}) >= ${CONFLICT_SIMILARITY_TRGM}
      order by similarity(content, ${input.content}) desc, id desc
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : itemOf(rows.rows[0]);
  }

  private async insertVersion(trx: Trx, memoryId: number, versionNo: number, version: NewMemoryVersion): Promise<number> {
    const rows = await sql<{ id: string }>`
      insert into memory_versions (
        public_id, memory_id, version_no, content, structured, content_hash,
        importance, confidence, sensitivity, provenance, status, created_by
      ) values (
        ${version.publicId}, ${memoryId}, ${versionNo}, ${version.content},
        ${JSON.stringify(version.structured)}::jsonb, ${version.contentHash},
        ${version.importance}, ${version.confidence}, ${version.sensitivity},
        ${JSON.stringify(version.provenance)}::jsonb, 'active', ${version.createdBy}
      )
      returning id
    `.execute(trx);
    return Number(rows.rows[0]?.id);
  }

  async create(trx: Trx, item: NewMemoryItem, version: NewMemoryVersion): Promise<MemoryItem> {
    const rows = await sql<ItemRow>`
      insert into memory_items (
        public_id, org_id, namespace_id, scope_type, subject_user_id, subject_agent_id,
        memory_type, content, structured, content_hash, importance, confidence,
        sensitivity, provenance, valid_from, expires_at, retention_class, status, created_by
      ) values (
        ${item.publicId}, ${item.orgId}, ${item.scope.namespaceId}, ${item.scope.scopeType},
        ${item.scope.subjectUserId}, ${item.scope.subjectAgentId}, ${item.memoryType},
        ${item.content}, ${JSON.stringify(item.structured)}::jsonb, ${item.contentHash},
        ${item.importance}, ${item.confidence}, ${item.sensitivity},
        ${JSON.stringify(item.provenance)}::jsonb, ${item.validFrom}, ${item.expiresAt},
        ${item.retentionClass}, 'active', ${item.createdBy}
      )
      returning ${sql.raw(ITEM_COLUMNS)}
    `.execute(trx);
    const created = rows.rows[0];
    if (created === undefined) throw new Error("memory item insert returned no row");
    const versionId = await this.insertVersion(trx, Number(created.id), 1, version);
    const updated = await sql<ItemRow>`
      update memory_items set current_version_id = ${versionId}, updated_at = now()
      where id = ${created.id}
      returning ${sql.raw(ITEM_COLUMNS)}
    `.execute(trx);
    return itemOf(updated.rows[0]!);
  }

  async appendVersion(
    trx: Trx,
    input: {
      memoryId: number;
      version: NewMemoryVersion;
      current: CurrentMemoryPatch;
      validFrom: Date | null;
    },
  ): Promise<{ item: MemoryItem; versionNo: number }> {
    // Two statements on purpose: the max() subquery of a combined
    // `select ... for update` runs as an InitPlan below the LockRows node,
    // i.e. before the lock is held, so concurrent appends would compute the
    // same version_no and collide on uk_memory_versions_no (reproduced in tests).
    await sql`select id from memory_items where id = ${input.memoryId} for update`.execute(trx);
    const locked = await sql<{ version_no: number | null }>`
      select max(version_no) as version_no from memory_versions where memory_id = ${input.memoryId}
    `.execute(trx);
    const versionNo = (locked.rows[0]?.version_no ?? 0) + 1;
    await sql`
      update memory_versions set status = 'superseded'
      where memory_id = ${input.memoryId} and status = 'active'
    `.execute(trx);
    const versionId = await this.insertVersion(trx, input.memoryId, versionNo, input.version);
    const rows = await sql<ItemRow>`
      update memory_items
      set content = ${input.current.content}, structured = ${JSON.stringify(input.current.structured)}::jsonb,
        content_hash = ${input.current.contentHash}, importance = ${input.current.importance},
        confidence = ${input.current.confidence}, sensitivity = ${input.current.sensitivity},
        current_version_id = ${versionId},
        valid_from = coalesce(${input.validFrom}, valid_from, now()), updated_at = now()
      where id = ${input.memoryId}
      returning ${sql.raw(ITEM_COLUMNS)}
    `.execute(trx);
    return { item: itemOf(rows.rows[0]!), versionNo };
  }

  async findByPublicId(executor: Executor, orgId: number, publicId: string): Promise<MemoryItem | null> {
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where org_id = ${orgId} and public_id = ${publicId}
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : itemOf(rows.rows[0]);
  }

  async list(executor: Executor, input: ListMemoryInput): Promise<MemoryItem[]> {
    if (input.scopes.length === 0) return [];
    const statuses = input.statuses ?? ["active"];
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where org_id = ${input.orgId} and status = any(${sql.val(statuses)}::varchar[])
        and (${scopeAny(input.scopes)})
        ${input.memoryTypes === undefined
          ? sql``
          : sql`and memory_type = any(${sql.val(input.memoryTypes)}::varchar[])`}
        ${input.sensitivityLevels === undefined
          ? sql``
          : sql`and sensitivity = any(${sql.val(input.sensitivityLevels)}::varchar[])`}
      order by id desc
      limit ${input.limit} offset ${input.offset}
    `.execute(executor);
    return rows.rows.map(itemOf);
  }

  async recall(
    executor: Executor,
    input: RecallMemoryInput,
  ): Promise<Array<{ item: MemoryItem; score: number }>> {
    if (input.scopes.length === 0) return [];
    const query = sql`plainto_tsquery('simple', ${input.query})`;
    const rows = await sql<ItemRow & { score: string }>`
      select ${sql.raw(ITEM_COLUMNS)},
        greatest(
          coalesce(ts_rank(content_tsv, ${query}), 0),
          similarity(content, ${input.query})
        ) as score
      from memory_items
      where org_id = ${input.orgId} and status = 'active'
        and (${scopeAny(input.scopes)})
        and (content_tsv @@ ${query} or similarity(content, ${input.query}) >= 0.3)
        ${input.memoryTypes === undefined
          ? sql``
          : sql`and memory_type = any(${sql.val(input.memoryTypes)}::varchar[])`}
        ${input.sensitivityLevels === undefined
          ? sql``
          : sql`and sensitivity = any(${sql.val(input.sensitivityLevels)}::varchar[])`}
      order by score desc, id desc
      limit ${input.limit}
    `.execute(executor);
    return rows.rows.map((row) => ({ item: itemOf(row), score: Number(row.score) }));
  }

  async forget(trx: Trx, memoryId: number): Promise<void> {
    // memory_vectors only exists when pgvector was available at migration time.
    const exists = await sql<{ present: boolean }>`
      select to_regclass('memory_vectors') is not null as present
    `.execute(trx);
    if (exists.rows[0]?.present === true) {
      await sql`delete from memory_vectors where memory_id = ${memoryId}`.execute(trx);
    }
    await sql`
      update memory_items set status = 'forgotten', updated_at = now() where id = ${memoryId}
    `.execute(trx);
  }

  async archive(trx: Trx, memoryId: number): Promise<void> {
    await sql`
      update memory_items set status = 'archived', updated_at = now() where id = ${memoryId}
    `.execute(trx);
  }

  async listExpirable(executor: Executor, now: Date, limit: number): Promise<MemoryItem[]> {
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where status = 'active' and expires_at is not null and expires_at <= ${now}
      order by expires_at asc, id asc
      limit ${limit}
    `.execute(executor);
    return rows.rows.map(itemOf);
  }

  async listActiveForMaintenance(
    executor: Executor,
    input: { orgId?: number; afterId?: number; limit: number },
  ): Promise<MemoryItem[]> {
    const rows = await sql<ItemRow>`
      select ${sql.raw(ITEM_COLUMNS)} from memory_items
      where status = 'active' and id > ${input.afterId ?? 0}
        ${input.orgId === undefined ? sql`` : sql`and org_id = ${input.orgId}`}
      order by id asc
      limit ${input.limit}
    `.execute(executor);
    return rows.rows.map(itemOf);
  }

  async currentVersionNo(executor: Executor, memoryId: number): Promise<number> {
    const rows = await sql<{ version_no: number | null }>`
      select max(version_no) as version_no from memory_versions where memory_id = ${memoryId}
    `.execute(executor);
    return rows.rows[0]?.version_no ?? 1;
  }

  async supersede(trx: Trx, memoryId: number, summaryId: number, now: Date): Promise<void> {
    await sql`
      update memory_items
      set status = 'superseded', superseded_by_id = ${summaryId}, valid_to = ${now}, updated_at = ${now}
      where id = ${memoryId} and status = 'active'
    `.execute(trx);
    await sql`
      update memory_versions set status = 'superseded'
      where memory_id = ${memoryId} and status = 'active'
    `.execute(trx);
  }

  async decay(
    trx: Trx,
    input: { memoryId: number; importance: number; confidence: number; status: MemoryStatus; now: Date },
  ): Promise<void> {
    await sql`
      update memory_items
      set importance = ${input.importance}, confidence = ${input.confidence},
        status = ${input.status}, updated_at = ${input.now}
      where id = ${input.memoryId} and status = 'active'
    `.execute(trx);
  }
}
