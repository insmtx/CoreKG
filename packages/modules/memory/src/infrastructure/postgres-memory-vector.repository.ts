import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type {
  Executor,
  MemoryVectorCandidate,
  MemoryVectorRepository,
  MissingVectorRow,
} from "../application/ports.js";

const vectorOf = (embedding: number[]): string => JSON.stringify(embedding);

/**
 * `memory_vectors` projection store (design §6.3/§10.3). One row per
 * (memory version, embedding profile), so profiles coexist and old profiles
 * stay queryable after a re-embed.
 */
export class PostgresMemoryVectorRepository implements MemoryVectorRepository {
  constructor(private readonly db: Db) {}

  async vectorAvailable(executor?: Executor): Promise<boolean> {
    // The table is only created when pgvector was installed at migration time.
    const result = await sql<{ available: boolean }>`
      select exists (
        select 1 from pg_extension where extname = 'vector'
      ) and to_regclass('memory_vectors') is not null as available
    `.execute(executor ?? this.db);
    return result.rows[0]?.available === true;
  }

  async profileExists(input: { orgId: number; profileId: number }): Promise<boolean> {
    const result = await sql<{ ok: boolean }>`
      select exists (
        select 1 from model_profiles
        where id = ${input.profileId} and org_id = ${input.orgId}
          and scene = 'embedding' and status = 'active'
      ) as ok
    `.execute(this.db);
    return result.rows[0]?.ok === true;
  }

  async upsertVector(input: {
    memoryId: number;
    memoryVersionId: number;
    profileId: number;
    embedding: number[];
  }): Promise<void> {
    await sql`
      insert into memory_vectors (memory_id, memory_version_id, profile_id, embedding, updated_at)
      values (${input.memoryId}, ${input.memoryVersionId}, ${input.profileId},
        ${vectorOf(input.embedding)}::vector, now())
      on conflict (memory_id, memory_version_id, profile_id) do update set
        embedding = excluded.embedding,
        updated_at = now()
    `.execute(this.db);
  }

  async findMissingForProfile(input: {
    orgId: number;
    profileId: number;
    limit: number;
  }): Promise<MissingVectorRow[]> {
    const rows = await sql<{ memory_id: string; memory_version_id: string; content: string }>`
      select i.id as memory_id, v.id as memory_version_id, v.content
      from memory_items i
      join memory_versions v on v.id = i.current_version_id and v.status = 'active'
      where i.org_id = ${input.orgId} and i.status = 'active'
        and not exists (
          select 1 from memory_vectors mv
          where mv.memory_id = i.id and mv.memory_version_id = v.id and mv.profile_id = ${input.profileId}
        )
      order by i.id
      limit ${input.limit}
    `.execute(this.db);
    return rows.rows.map((row) => ({
      memoryId: Number(row.memory_id),
      memoryVersionId: Number(row.memory_version_id),
      content: row.content,
    }));
  }

  async nearestForProfile(input: {
    orgId: number;
    profileId: number;
    embedding: number[];
    limit: number;
  }): Promise<MemoryVectorCandidate[]> {
    // Candidates stay untrusted until the recall service rejoins them against
    // the scoped, sensitivity-filtered rows (design §10.3 permission pushdown).
    const vector = vectorOf(input.embedding);
    const rows = await sql<{ memory_id: string; similarity: string }>`
      select mv.memory_id, 1 - (mv.embedding <=> ${vector}::vector) as similarity
      from memory_vectors mv
      join memory_items i on i.id = mv.memory_id
        and i.org_id = ${input.orgId} and i.status = 'active'
      join memory_versions v on v.id = mv.memory_version_id
        and v.id = i.current_version_id and v.status = 'active'
      where mv.profile_id = ${input.profileId}
      order by mv.embedding <=> ${vector}::vector
      limit ${input.limit}
    `.execute(this.db);
    return rows.rows.map((row) => ({ memoryId: Number(row.memory_id), similarity: Number(row.similarity) }));
  }
}
