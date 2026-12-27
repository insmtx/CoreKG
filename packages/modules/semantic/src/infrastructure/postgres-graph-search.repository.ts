import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { entityContentHash } from "../domain/entity.js";
import type {
  GraphSearchVectorStore,
  GraphVectorHit,
  GraphVectorNeighborQuery,
  GraphVectorTarget,
  GraphVectorUpsert,
} from "../application/graph-search-port.js";

const vectorOf = (embedding: number[]): string => JSON.stringify(embedding);

/**
 * `graph_search_vectors` projection store (stage 1 task 1.5). One row per
 * (namespace, target, embedding profile); upserts are monotonic in
 * target_version, equal versions refresh alias-only content changes.
 */
export class PostgresGraphSearchRepository implements GraphSearchVectorStore {
  constructor(private readonly db: Db) {}

  async available(): Promise<boolean> {
    // The table is only created when pgvector was installed at migration time.
    const result = await sql<{ available: boolean }>`
      select exists (
        select 1 from pg_extension where extname = 'vector'
      ) and to_regclass('graph_search_vectors') is not null as available
    `.execute(this.db);
    return result.rows[0]?.available === true;
  }

  async upsert(input: GraphVectorUpsert): Promise<void> {
    // One statement = one transaction; an older version can never overwrite
    // a newer projection, an equal version refreshes it (alias changes).
    await sql`
      insert into graph_search_vectors (
        org_id, namespace_id, target_type, target_id, target_public_id,
        target_version, content_hash, model_profile_id, embedding,
        status, indexed_at, updated_at
      ) values (
        ${input.orgId}, ${input.namespaceId}, ${input.targetType}, ${input.targetId},
        ${input.targetPublicId}, ${input.targetVersion}, ${input.contentHash},
        ${input.modelProfileId}, ${vectorOf(input.embedding)}::vector,
        'active', now(), now()
      )
      on conflict (namespace_id, target_type, target_id, model_profile_id) do update set
        target_public_id = excluded.target_public_id,
        target_version = excluded.target_version,
        content_hash = excluded.content_hash,
        embedding = excluded.embedding,
        status = 'active',
        indexed_at = now(),
        updated_at = now()
      where graph_search_vectors.target_version <= excluded.target_version
    `.execute(this.db);
  }

  async invalidate(target: GraphVectorTarget): Promise<void> {
    await sql`
      update graph_search_vectors set status = 'stale', updated_at = now()
      where org_id = ${target.orgId} and namespace_id = ${target.namespaceId}
        and target_type = ${target.targetType} and target_id = ${target.targetId}
    `.execute(this.db);
  }

  async remove(target: GraphVectorTarget): Promise<void> {
    await sql`
      delete from graph_search_vectors
      where org_id = ${target.orgId} and namespace_id = ${target.namespaceId}
        and target_type = ${target.targetType} and target_id = ${target.targetId}
    `.execute(this.db);
  }

  async nearest(query: GraphVectorNeighborQuery): Promise<GraphVectorHit[]> {
    // Live-target and ACL filters run before ranking/limit; version and hash
    // are re-verified by the service so stale hits can degrade explicitly.
    const vector = vectorOf(query.embedding);
    const rows = await sql<{
      target_id: string;
      target_public_id: string;
      target_version: number;
      content_hash: string;
      score: string;
    }>`
      select v.target_id, v.target_public_id, v.target_version, v.content_hash,
             1 - (v.embedding <=> ${vector}::vector) as score
      from graph_search_vectors v
      join entities e on e.id = v.target_id
      where v.org_id = ${query.orgId} and v.namespace_id = ${query.namespaceId}
        and v.target_type = 'entity' and v.status = 'active'
        and v.model_profile_id = ${query.modelProfileId}
        and e.merged_into is null
        and e.status not in ('merged', 'deprecated', 'rejected')
        and ${query.readFilter.readableSql("entity", query.caller, "e")}
      order by v.embedding <=> ${vector}::vector
      limit ${query.limit}
    `.execute(this.db);
    return rows.rows.map((row) => ({
      targetId: Number(row.target_id),
      targetPublicId: row.target_public_id,
      targetVersion: row.target_version,
      contentHash: row.content_hash,
      score: Number(row.score),
    }));
  }

  async vector(entityId: Id): Promise<number[] | undefined> {
    if (!(await this.available())) return undefined;
    const entity = await sql<{
      canonical_name: string;
      normalized_name: string;
      class_id: string;
      class_key: string | null;
      properties: Record<string, unknown>;
      version: number;
      status: string;
      merged_into: string | null;
    }>`
      select canonical_name, normalized_name, class_id, class_key, properties,
             version, status, merged_into
      from entities where id = ${entityId}
    `.execute(this.db);
    const row = entity.rows[0];
    if (row === undefined) return undefined;
    if (row.merged_into !== null || ["merged", "deprecated", "rejected"].includes(row.status)) {
      return undefined;
    }
    // Aliases cannot be hashed in SQL; verify the authoritative content here.
    const aliases = await sql<{ normalized_alias: string }>`
      select normalized_alias from entity_aliases where entity_id = ${entityId}
    `.execute(this.db);
    const hash = entityContentHash({
      canonicalName: row.canonical_name,
      normalizedName: row.normalized_name,
      classId: Number(row.class_id),
      classKey: row.class_key,
      properties: row.properties,
      aliases: aliases.rows.map((alias) => alias.normalized_alias),
    });
    const vectors = await sql<{ embedding: string }>`
      select embedding::text as embedding from graph_search_vectors
      where target_type = 'entity' and target_id = ${entityId}
        and status = 'active' and target_version = ${row.version} and content_hash = ${hash}
      order by model_profile_id
      limit 1
    `.execute(this.db);
    const vectorRow = vectors.rows[0];
    return vectorRow === undefined ? undefined : (JSON.parse(vectorRow.embedding) as number[]);
  }
}
