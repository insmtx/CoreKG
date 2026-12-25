import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type { PassageDraft } from "../domain/passage.js";
import type {
  ChunkAcl,
  PassageRepository,
  PassageVersionContext,
  PublishRunFence,
  PublishVersionLock,
  ReembedCandidate,
  RunPassageEvidenceInput,
  StoredChunk,
  Trx,
} from "../application/ports.js";

interface ContextRow {
  version_id: string;
  document_id: string;
  org_id: string;
  namespace_id: string;
  version_no: number;
  document_public_id: string;
  version_public_id: string;
  ir_uri: string;
  content_kind: PassageVersionContext["contentKind"];
  parse_status: string;
  version_status: PassageVersionContext["versionStatus"];
  index_status: PassageVersionContext["indexStatus"];
  published_run_id: string | null;
}

const contextOf = (row: ContextRow): PassageVersionContext => ({
  versionId: Number(row.version_id),
  documentId: Number(row.document_id),
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  versionNo: row.version_no,
  documentPublicId: row.document_public_id,
  versionPublicId: row.version_public_id,
  irUri: row.ir_uri,
  contentKind: row.content_kind,
  parseStatus: row.parse_status,
  versionStatus: row.version_status,
  indexStatus: row.index_status,
  publishedRunId: row.published_run_id === null ? null : Number(row.published_run_id),
});

const vectorOf = (embedding: number[]): string => JSON.stringify(embedding);

export class PostgresPassageRepository implements PassageRepository {
  constructor(private readonly db: Db) {}

  async findVersionContext(versionId: number): Promise<PassageVersionContext | undefined> {
    const result = await sql<ContextRow>`
      select
        v.id as version_id,
        v.document_id,
        v.org_id,
        v.namespace_id,
        v.version_no,
        d.public_id as document_public_id,
        v.public_id as version_public_id,
        v.ir_uri,
        v.content_kind,
        v.parse_status,
        v.status as version_status,
        v.index_status,
        v.published_run_id
      from document_versions v
      join documents d on d.id = v.document_id
      where v.id = ${versionId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : contextOf(result.rows[0]);
  }

  async vectorsAvailable(): Promise<boolean> {
    const result = await sql<{ available: boolean }>`
      select exists (
        select 1 from pg_extension where extname = 'vector'
      ) and to_regclass('chunk_vectors') is not null as available
    `.execute(this.db);
    return result.rows[0]?.available === true;
  }

  async saveVersion(
    trx: Trx,
    input: {
      version: PassageVersionContext;
      passages: PassageDraft[];
      chunkerVersion: string;
      profileId: number | null;
      chunkStatus: "pending" | "lexical";
      chunkAcl?: ChunkAcl;
      runId?: number | null;
      status?: "active" | "staged";
    },
  ): Promise<{ passageIds: number[]; chunks: StoredChunk[] }> {
    const version = input.version;
    const chunkerVersion = input.chunkerVersion;
    const runId = input.runId ?? null;
    const status = input.status ?? "active";
    const chunkAcl = input.chunkAcl ?? {
      visibility: "space" as const,
      aclRead: [],
      aclDeptRead: [],
      aclOrg: false,
      aclTruncated: false,
    };
    // Cleanup is scoped to this run (NULL = direct builds): other runs' staged
    // products must survive. Dropping old chunks also drops their vectors via FK.
    await sql`
      delete from chunks
      where document_version_id = ${version.versionId}
        and run_id is not distinct from ${runId}
    `.execute(trx);
    await sql`
      update passages set status = 'invalid', updated_at = now()
      where document_version_id = ${version.versionId}
        and run_id is not distinct from ${runId}
        and chunker_version <> ${chunkerVersion}
        and status <> 'invalid'
    `.execute(trx);
    await sql`
      delete from passages
      where document_version_id = ${version.versionId}
        and run_id is not distinct from ${runId}
        and chunker_version = ${chunkerVersion}
        and section_no > ${input.passages.length}
    `.execute(trx);
    if (runId === null) {
      // A direct rebuild/rollback supersedes any published run: invalidate other
      // runs' ACTIVE passages/chunks and drop their vectors so only one active
      // set remains. In-flight runs' staged rows are left untouched.
      await sql`
        update passages set status = 'invalid', updated_at = now()
        where document_version_id = ${version.versionId}
          and run_id is not null
          and status = 'active'
      `.execute(trx);
      await sql`
        update chunks c set status = 'invalid', updated_at = now()
        from passages p
        where c.passage_id = p.id
          and c.document_version_id = ${version.versionId}
          and c.run_id is not null
          and c.status <> 'invalid'
          and p.status = 'invalid'
      `.execute(trx);
      if (await this.vectorsAvailable()) {
        await sql`
          delete from chunk_vectors
          where chunk_id in (
            select c.id from chunks c
            join passages p on p.id = c.passage_id
            where c.document_version_id = ${version.versionId}
              and c.run_id is not null
              and p.status = 'invalid'
          )
        `.execute(trx);
      }
    }

    const passageIds: number[] = [];
    const chunks: StoredChunk[] = [];
    for (const passage of input.passages) {
      // `status = excluded.status` could downgrade published rows on a re-delivered
      // staged build; buildVersion refuses staging when published_run_id = runId
      // (run_already_published), so this upsert only ever sees unpublished runs.
      const inserted = await sql<{ id: string }>`
        insert into passages (
          public_id, org_id, namespace_id, document_id, document_version_id,
          section_no, heading_path, content, content_type, token_count, page_start,
          page_end, block_refs, chunker_version, status, run_id
        ) values (
          ${createId()}, ${version.orgId}, ${version.namespaceId},
          ${version.documentId},
          ${version.versionId}, ${passage.sectionNo}, ${passage.headingPath},
          ${passage.content}, ${passage.contentType}, ${passage.tokenCount},
          ${passage.pageStart}, ${passage.pageEnd}, ${passage.blockRefs},
          ${passage.chunkerVersion}, ${status}, ${runId}
        )
        on conflict (document_version_id, run_id, chunker_version, section_no) do update set
          heading_path = excluded.heading_path,
          content = excluded.content,
          content_type = excluded.content_type,
          token_count = excluded.token_count,
          page_start = excluded.page_start,
          page_end = excluded.page_end,
          block_refs = excluded.block_refs,
          status = excluded.status,
          updated_at = now()
        returning id
      `.execute(trx);
      const passageId = Number(inserted.rows[0]!.id);
      passageIds.push(passageId);

      for (const chunk of passage.chunks) {
        const row = await sql<{ id: string }>`
          insert into chunks (
            public_id, org_id, namespace_id, document_id, document_version_id,
            passage_id, profile_id, chunker_version, sequence, content, token_count, status,
            visibility, acl_read, acl_dept_read, acl_org, acl_truncated, run_id
          ) values (
            ${createId()}, ${version.orgId}, ${version.namespaceId},
            ${version.documentId},
            ${version.versionId}, ${passageId}, ${input.profileId}, ${passage.chunkerVersion},
            ${chunk.sequence}, ${chunk.content}, ${chunk.tokenCount}, ${input.chunkStatus},
            ${chunkAcl.visibility}, ${chunkAcl.aclRead}::bigint[],
            ${chunkAcl.aclDeptRead}::bigint[], ${chunkAcl.aclOrg}, ${chunkAcl.aclTruncated},
            ${runId}
          )
          returning id
        `.execute(trx);
        chunks.push({
          chunkId: Number(row.rows[0]!.id),
          passageId,
          content: chunk.content,
        });
      }
    }
    return { passageIds, chunks };
  }

  async setChunkStatuses(
    trx: Trx,
    chunkIds: number[],
    status: "embedded" | "failed",
  ): Promise<void> {
    if (chunkIds.length === 0) {
      return;
    }
    await sql`
      update chunks set status = ${status}, updated_at = now()
      where id = any(${chunkIds})
    `.execute(trx);
  }

  async upsertVectors(
    items: Array<{ chunkId: number; profileId: number; embedding: number[] }>,
  ): Promise<void> {
    for (const item of items) {
      await sql`
        insert into chunk_vectors (chunk_id, profile_id, embedding, updated_at)
        values (${item.chunkId}, ${item.profileId}, ${vectorOf(item.embedding)}::vector, now())
        on conflict (chunk_id, profile_id) do update set
          embedding = excluded.embedding,
          updated_at = now()
      `.execute(this.db);
    }
  }

  async findReembedCandidates(input: {
    orgId: number;
    profileId: number;
    limit: number;
  }): Promise<ReembedCandidate[]> {
    // Only published content is worth embedding: staged/invalid passages are
    // invisible and may belong to superseded runs.
    const result = await sql<{ id: string; content: string }>`
      select c.id, c.content from chunks c
      join passages p on p.id = c.passage_id
      where c.org_id = ${input.orgId} and c.status in ('lexical', 'failed')
        and p.status = 'active'
      order by c.id
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({ chunkId: Number(row.id), content: row.content }));
  }

  async markReembedded(input: {
    chunkId: number;
    profileId: number;
    embedding: number[];
  }): Promise<void> {
    await sql`
      update chunks
      set profile_id = ${input.profileId}, status = 'embedded', updated_at = now()
      where id = ${input.chunkId}
    `.execute(this.db);
    await this.upsertVectors([input]);
  }

  async markChunkFailed(chunkId: number): Promise<void> {
    await sql`update chunks set status = 'failed', updated_at = now() where id = ${chunkId}`.execute(
      this.db,
    );
  }

  async invalidateVersion(trx: Trx, versionId: number): Promise<number> {
    const passages = await sql`
      update passages set status = 'invalid', updated_at = now()
      where document_version_id = ${versionId} and status = 'active'
    `.execute(trx);
    await sql`
      update chunks set status = 'invalid', updated_at = now()
      where document_version_id = ${versionId} and status <> 'invalid'
    `.execute(trx);
    if (await this.vectorsAvailable()) {
      await sql`
        delete from chunk_vectors
        where chunk_id in (select id from chunks where document_version_id = ${versionId})
      `.execute(trx);
    }
    return Number(passages.numAffectedRows ?? 0);
  }

  async versionIdsForDocument(documentId: number): Promise<number[]> {
    const result = await sql<{ id: string }>`
      select id from document_versions
      where document_id = ${documentId} and status <> 'invalid'
      order by id
    `.execute(this.db);
    return result.rows.map((row) => Number(row.id));
  }

  async countPassages(versionId: number): Promise<number> {
    const result = await sql<{ count: string }>`
      select count(*) as count from passages
      where document_version_id = ${versionId} and status = 'active'
    `.execute(this.db);
    return Number(result.rows[0]?.count ?? 0);
  }

  async countRunPassages(versionId: number, runId: number | null): Promise<number> {
    const result = await sql<{ count: string }>`
      select count(*) as count from passages
      where document_version_id = ${versionId}
        and run_id is not distinct from ${runId}
        and status in ('active', 'staged')
    `.execute(this.db);
    return Number(result.rows[0]?.count ?? 0);
  }

  async activateRunPassages(
    trx: Trx,
    input: { versionId: number; runId: number },
  ): Promise<void> {
    const { versionId, runId } = input;
    await sql`
      update passages set status = 'active', updated_at = now()
      where document_version_id = ${versionId} and run_id = ${runId} and status = 'staged'
    `.execute(trx);
    // Other runs and direct NULL-run rows must never serve after this publish.
    await sql`
      update passages set status = 'invalid', updated_at = now()
      where document_version_id = ${versionId}
        and run_id is distinct from ${runId}
        and status <> 'invalid'
    `.execute(trx);
    await sql`
      update chunks set status = 'invalid', updated_at = now()
      where document_version_id = ${versionId}
        and run_id is distinct from ${runId}
        and status <> 'invalid'
    `.execute(trx);
    if (await this.vectorsAvailable()) {
      await sql`
        delete from chunk_vectors
        where chunk_id in (
          select id from chunks
          where document_version_id = ${versionId} and run_id is distinct from ${runId}
        )
      `.execute(trx);
    }
  }

  async lockVersionForPublish(
    trx: Trx,
    versionId: number,
  ): Promise<PublishVersionLock | undefined> {
    const result = await sql<{
      pipeline_generation: string;
      published_run_id: string | null;
      content_kind: PublishVersionLock["contentKind"];
      parse_status: string;
      version_status: string;
    }>`
      select pipeline_generation, published_run_id, content_kind, parse_status,
             status as version_status
      from document_versions
      where id = ${versionId}
      for update
    `.execute(trx);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      generation: Number(row.pipeline_generation),
      publishedRunId: row.published_run_id === null ? null : Number(row.published_run_id),
      contentKind: row.content_kind,
      parseStatus: row.parse_status,
      versionStatus: row.version_status,
    };
  }

  async findRunForPublish(trx: Trx, runId: number): Promise<PublishRunFence | undefined> {
    const result = await sql<{
      status: string;
      fence_token: string;
      document_version_id: string;
    }>`
      select status, fence_token, document_version_id
      from pipeline_runs
      where id = ${runId}
    `.execute(trx);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      status: row.status,
      fenceToken: Number(row.fence_token),
      documentVersionId: Number(row.document_version_id),
    };
  }

  async findRunPassagesForEvidence(
    trx: Trx,
    input: { versionId: number; runId: number },
  ): Promise<RunPassageEvidenceInput[]> {
    const result = await sql<{
      id: string;
      content: string;
      block_refs: string[];
      page_start: number | null;
    }>`
      select id, content, block_refs, page_start from passages
      where document_version_id = ${input.versionId}
        and run_id = ${input.runId}
        and status = 'active'
      order by section_no
    `.execute(trx);
    return result.rows.map((row) => ({
      passageId: Number(row.id),
      content: row.content,
      blockId: row.block_refs[0] ?? "",
      page: row.page_start,
    }));
  }
}

