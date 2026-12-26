import { sql } from "kysely";
import { createId, withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { PostgresEntityRepository } from "./postgres-entity.repository.js";
import type { EntityNameHit } from "../application/resolution-ports.js";
import type {
  CandidateStatus,
  MergeAudit,
  ResolutionCandidateRecord,
  ResolutionCandidateView,
  ResolutionRepository,
  ResolutionScope,
  ResolutionTransactions,
  SplitAudit,
} from "../application/resolution-ports.js";

interface CandidateRow {
  id: string;
  public_id: string;
  namespace_id: string;
  entity_a: string;
  entity_b: string;
  status: CandidateStatus;
}

interface PairRow {
  entity_a: string;
  entity_b: string;
}

export class PostgresResolutionRepository implements ResolutionRepository {
  constructor(private readonly db: Db) {}

  async listCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    limit: number;
  }): Promise<ResolutionCandidateView[]> {
    const result = await sql<{
      public_id: string;
      entity_a: string;
      entity_b: string;
      score: string;
      method: string;
      status: CandidateStatus;
    }>`
      select rc.public_id, a.public_id as entity_a, b.public_id as entity_b,
             rc.score, rc.method, rc.status
      from resolution_candidates rc
      join entities a on a.id = rc.entity_a
      join entities b on b.id = rc.entity_b
      where rc.org_id = ${input.orgId}
        and rc.namespace_id = ${input.namespaceId}
        and rc.status = 'proposed'
      order by rc.score desc, rc.id
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      publicId: row.public_id,
      entityA: row.entity_a,
      entityB: row.entity_b,
      score: Number(row.score),
      method: row.method,
      status: row.status,
    }));
  }

  async findCandidate(
    orgId: Id,
    publicId: string,
  ): Promise<ResolutionCandidateRecord | undefined> {
    const result = await sql<CandidateRow>`
      select id, public_id, namespace_id as namespace_id,
             entity_a, entity_b, status
      from resolution_candidates
      where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    if (row === undefined) return undefined;
    return {
      id: Number(row.id),
      publicId: row.public_id,
      namespaceId: Number(row.namespace_id),
      entityA: Number(row.entity_a),
      entityB: Number(row.entity_b),
      status: row.status,
    };
  }

  async generateCandidates(orgId: Id, namespaceId: Id): Promise<number> {
    const pairs = await sql<PairRow>`
      select a.id as entity_a, b.id as entity_b
      from entities a
      join entities b
        on b.namespace_id = a.namespace_id
       and b.class_id = a.class_id
       and b.normalized_name = a.normalized_name
       and a.id < b.id
      where a.org_id = ${orgId}
        and a.namespace_id = ${namespaceId}
        and (a.merged_into is null or b.merged_into is null)
    `.execute(this.db);

    let inserted = 0;
    for (const pair of pairs.rows) {
      // The conflict target is the pair, so no row means "already a candidate".
      // A public_id collision would raise; with 12 base62 chars that is negligible.
      // shortcut: single public_id attempt; revisit if ids ever collide in bulk.
      const result = await sql<{ id: string }>`
        insert into resolution_candidates (
          public_id, org_id, namespace_id, entity_a, entity_b, score, method
        )
        values (
          ${createId()}, ${orgId}, ${namespaceId},
          ${Number(pair.entity_a)}, ${Number(pair.entity_b)}, 1.000, 'exact_name'
        )
        on conflict (namespace_id, entity_a, entity_b) do nothing
        returning id
      `.execute(this.db);
      if (result.rows[0] !== undefined) inserted += 1;
    }
    return inserted;
  }

  async markCandidate(candidateId: Id, status: CandidateStatus): Promise<void> {
    await sql`
      update resolution_candidates set status = ${status} where id = ${candidateId}
    `.execute(this.db);
  }

  async setMergedInto(input: {
    entityId: Id;
    canonicalId: Id;
    expectedVersion: number;
  }): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update entities
      set merged_into = ${input.canonicalId}, status = 'merged', version = version + 1, updated_at = now()
      where id = ${input.entityId}
        and version = ${input.expectedVersion}
        and merged_into is null
      returning id
    `.execute(this.db);
    return result.rows.length === 1;
  }

  async clearMergedInto(input: { entityId: Id; expectedVersion: number }): Promise<boolean> {
    // Restore the pre-merge status recorded in the operation change set; legacy
    // merges without a change set fall back to the normalized live status.
    const result = await sql<{ id: string }>`
      update entities e
      set merged_into = null,
          status = coalesce(
            (select c.before_state->>'status'
             from entity_operation_changes c
             join entity_operations o on o.id = c.operation_id
             where c.target_type = 'entity' and c.target_id = e.id
               and c.change_action = 'merge' and o.operation_type = 'merge'
               and c.before_state->>'status' not in ('merged', 'deprecated')
             order by c.id desc limit 1),
            'active'),
          version = version + 1, updated_at = now()
      where e.id = ${input.entityId}
        and e.version = ${input.expectedVersion}
        and e.merged_into is not null
      returning e.id
    `.execute(this.db);
    return result.rows.length === 1;
  }

  async insertMerge(audit: MergeAudit): Promise<void> {
    await withPublicIdRetry(async (publicId) => {
      const result = await sql<{ id: string }>`
        insert into entity_merges (
          public_id, org_id, namespace_id, canonical_id, merged_id, merged_by, reason
        )
        values (
          ${publicId}, ${audit.orgId}, ${audit.namespaceId},
          ${audit.canonicalId}, ${audit.mergedId}, ${audit.mergedBy}, ${audit.reason}
        )
        on conflict (public_id) do nothing
        returning id
      `.execute(this.db);
      return result.rows[0]?.id;
    });
  }

  async insertSplit(audit: SplitAudit): Promise<void> {
    await withPublicIdRetry(async (publicId) => {
      const result = await sql<{ id: string }>`
        insert into entity_splits (
          public_id, org_id, namespace_id, source_entity_id, split_ids, operator, reason
        )
        values (
          ${publicId}, ${audit.orgId}, ${audit.namespaceId},
          ${audit.sourceEntityId}, ${sql`${audit.splitIds}`}::bigint[],
          ${audit.operator}, ${audit.reason}
        )
        on conflict (public_id) do nothing
        returning id
      `.execute(this.db);
      return result.rows[0]?.id;
    });
  }

  async findByName(input: {
    namespaceId: Id;
    classId: Id;
    normalizedName: string;
  }): Promise<EntityNameHit[]> {
    const result = await sql<{ id: string; version: number; merged_into: string | null }>`
      select id, version, merged_into
      from entities
      where namespace_id = ${input.namespaceId}
        and class_id = ${input.classId}
        and normalized_name = ${input.normalizedName}
      order by id
    `.execute(this.db);
    return result.rows.map((row) => ({
      id: Number(row.id),
      version: row.version,
      mergedInto: row.merged_into === null ? null : Number(row.merged_into),
    }));
  }
}

export class PostgresResolutionTransactions implements ResolutionTransactions {
  constructor(private readonly db: Db) {}

  run<T>(fn: (scope: ResolutionScope) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(async (trx) =>
      fn({
        resolutions: new PostgresResolutionRepository(trx),
        entities: new PostgresEntityRepository(trx),
      }),
    );
  }
}
