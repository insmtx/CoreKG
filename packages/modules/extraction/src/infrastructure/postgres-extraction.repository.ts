import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  Candidate,
  CandidateTarget,
  ExtractionRun,
  ExtractionStatus,
} from "../domain/extraction.js";
import type {
  ExtractionRepository,
  NewCandidate,
  NewRunInput,
  PassageRecord,
  RunPatch,
  VersionTarget,
} from "../application/ports.js";

interface RunRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  graph_id: string;
  document_id: string;
  document_version_id: string;
  pipeline_version: string;
  prompt_version: string;
  status: string;
  block_total: number;
  block_done: number;
  failed_blocks: number[];
  failures: unknown[];
  error: string;
  created_at: Date;
  updated_at: Date;
}

interface CandidateRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  run_id: string;
  target_type: string;
  payload: Candidate["payload"];
  confidence: string | null;
  evidence_ids: string[];
  status: string;
}

const RUN_SELECT = sql`
  id, public_id, org_id, coalesce(namespace_id, space_id) as namespace_id,
  graph_id, document_id, document_version_id,
  pipeline_version, prompt_version, status, block_total, block_done,
  failed_blocks, failures, error, created_at, updated_at
`;

function toRun(row: RunRow): ExtractionRun {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    graphId: Number(row.graph_id),
    documentId: Number(row.document_id),
    documentVersionId: Number(row.document_version_id),
    pipelineVersion: row.pipeline_version,
    promptVersion: row.prompt_version,
    status: row.status as ExtractionStatus,
    blockTotal: row.block_total,
    blockDone: row.block_done,
    failedBlocks: row.failed_blocks,
    failures: row.failures,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresExtractionRepository implements ExtractionRepository {
  constructor(private readonly db: Db) {}

  async createRun(input: NewRunInput): Promise<{ run: ExtractionRun; created: boolean }> {
    const inserted = await sql<RunRow>`
      insert into extraction_runs (
        public_id, org_id, space_id, namespace_id, graph_id, document_id, document_version_id,
        pipeline_version, prompt_version, created_by
      )
      values (
        ${createId()}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId},
        ${input.graphId},
        ${input.documentId}, ${input.documentVersionId}, ${input.pipelineVersion},
        ${input.promptVersion}, ${input.createdBy ?? null}
      )
      on conflict (document_version_id, pipeline_version, prompt_version) do nothing
      returning ${RUN_SELECT}
    `.execute(this.db);
    const insertedRow = inserted.rows[0];
    if (insertedRow !== undefined) {
      return { run: toRun(insertedRow), created: true };
    }
    const existing = await sql<RunRow>`
      select ${RUN_SELECT} from extraction_runs
      where document_version_id = ${input.documentVersionId}
        and pipeline_version = ${input.pipelineVersion}
        and prompt_version = ${input.promptVersion}
    `.execute(this.db);
    const row = existing.rows[0];
    if (row === undefined) {
      throw new Error("extraction run upsert lost its row");
    }
    return { run: toRun(row), created: false };
  }

  async findRun(orgId: Id, publicId: string): Promise<ExtractionRun | undefined> {
    const result = await sql<RunRow>`
      select ${RUN_SELECT} from extraction_runs
      where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRun(row);
  }

  async findRunById(id: Id): Promise<ExtractionRun | undefined> {
    const result = await sql<RunRow>`
      select ${RUN_SELECT} from extraction_runs where id = ${id}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRun(row);
  }

  async listRuns(input: { orgId: Id; graphId: Id; limit: number }): Promise<ExtractionRun[]> {
    const result = await sql<RunRow>`
      select ${RUN_SELECT} from extraction_runs
      where org_id = ${input.orgId} and graph_id = ${input.graphId}
      order by id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map(toRun);
  }

  async resolveVersionTargets(input: {
    orgId: Id;
    namespaceId: Id;
    documentPublicIds: string[] | undefined;
  }): Promise<VersionTarget[]> {
    const ids = input.documentPublicIds;
    const result = await sql<{
      document_id: string;
      document_public_id: string;
      version_id: string;
      version_public_id: string;
    }>`
      select d.id as document_id, d.public_id as document_public_id,
             dv.id as version_id, dv.public_id as version_public_id
      from documents d
      join document_versions dv on dv.id = d.current_version_id
      where d.org_id = ${input.orgId}
        and coalesce(d.namespace_id, d.space_id) = ${input.namespaceId}
        and coalesce(dv.namespace_id, dv.space_id) = ${input.namespaceId}
        and d.status = 'active'
        and d.deleted_at is null
        and dv.parse_status = 'parsed'
        and dv.status = 'active'
        ${ids === undefined ? sql`` : sql`and d.public_id = any(${ids}::text[])`}
      order by d.id
    `.execute(this.db);
    return result.rows.map((row) => ({
      documentId: Number(row.document_id),
      documentPublicId: row.document_public_id,
      versionId: Number(row.version_id),
      versionPublicId: row.version_public_id,
    }));
  }

  async findVersionTarget(input: {
    orgId: Id;
    namespaceId: Id;
    versionId: Id;
  }): Promise<VersionTarget | undefined> {
    const result = await sql<{
      document_id: string;
      document_public_id: string;
      version_id: string;
      version_public_id: string;
    }>`
      select d.id as document_id, d.public_id as document_public_id,
             dv.id as version_id, dv.public_id as version_public_id
      from document_versions dv
      join documents d on d.id = dv.document_id
      where dv.id = ${input.versionId}
        and d.org_id = ${input.orgId}
        and coalesce(d.namespace_id, d.space_id) = ${input.namespaceId}
        and dv.org_id = ${input.orgId}
        and coalesce(dv.namespace_id, dv.space_id) = ${input.namespaceId}
        and d.status = 'active'
        and d.deleted_at is null
        and d.current_version_id = dv.id
        and dv.parse_status = 'parsed'
        and dv.status = 'active'
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined
      ? undefined
      : {
          documentId: Number(row.document_id),
          documentPublicId: row.document_public_id,
          versionId: Number(row.version_id),
          versionPublicId: row.version_public_id,
        };
  }

  async passagesForVersion(versionId: Id): Promise<PassageRecord[]> {
    const result = await sql<{
      id: string;
      public_id: string;
      content: string;
      token_count: number;
      page_start: number | null;
      block_refs: string[];
    }>`
      select id, public_id, content, token_count, page_start, block_refs
      from passages
      where document_version_id = ${versionId} and status = 'active'
      order by section_no
    `.execute(this.db);
    return result.rows.map((row) => ({
      id: Number(row.id),
      publicId: row.public_id,
      content: row.content,
      tokenCount: row.token_count,
      pageStart: row.page_start,
      blockRefs: row.block_refs,
    }));
  }

  async evidenceIdsForPassages(input: {
    orgId: Id;
    namespaceId: Id;
    passageIds: Id[];
  }): Promise<Map<Id, Id>> {
    const map = new Map<Id, Id>();
    if (input.passageIds.length === 0) {
      return map;
    }
    const result = await sql<{ passage_id: string; id: string }>`
      select passage_id, id from evidences
      where org_id = ${input.orgId}
        and coalesce(namespace_id, space_id) = ${input.namespaceId}
        and evidence_type = 'document_passage'
        and status = 'active'
        and passage_id = any(${input.passageIds}::bigint[])
      order by id
    `.execute(this.db);
    for (const row of result.rows) {
      const passageId = Number(row.passage_id);
      if (!map.has(passageId)) {
        map.set(passageId, Number(row.id));
      }
    }
    return map;
  }

  async updateRun(id: Id, patch: RunPatch): Promise<void> {
    await sql`
      update extraction_runs
      set status = coalesce(${patch.status ?? null}, status),
          block_total = coalesce(${patch.blockTotal ?? null}, block_total),
          block_done = coalesce(${patch.blockDone ?? null}, block_done),
          failed_blocks = coalesce(${patch.failedBlocks ?? null}, failed_blocks),
          failures = coalesce(${patch.failures === undefined ? null : JSON.stringify(patch.failures)}::jsonb, failures),
          error = coalesce(${patch.error ?? null}, error),
          updated_at = now()
      where id = ${id}
    `.execute(this.db);
  }

  async insertCandidates(run: ExtractionRun, candidates: NewCandidate[]): Promise<number> {
    let inserted = 0;
    for (const candidate of candidates) {
      const result = await sql`
        insert into candidates (
          public_id, org_id, space_id, namespace_id, run_id, target_type, payload,
          payload_hash, confidence, evidence_ids
        )
        values (
          ${createId()}, ${run.orgId}, ${run.namespaceId}, ${run.namespaceId},
          ${run.id},
          ${candidate.targetType}, ${JSON.stringify(candidate.payload)}::jsonb,
          ${candidate.payloadHash}, ${candidate.confidence}, ${candidate.evidenceIds}
        )
        on conflict (run_id, target_type, payload_hash) do nothing
      `.execute(this.db);
      inserted += Number(result.numAffectedRows ?? 0);
    }
    return inserted;
  }

  async listCandidates(runId: Id): Promise<Candidate[]> {
    const result = await sql<CandidateRow>`
      select id, public_id, org_id, coalesce(namespace_id, space_id) as namespace_id,
             run_id, target_type, payload, confidence, evidence_ids, status
      from candidates
      where run_id = ${runId}
      order by id
    `.execute(this.db);
    return result.rows.map(toCandidate);
  }

  async findCandidateByPublicId(orgId: Id, publicId: string): Promise<Candidate | undefined> {
    const result = await sql<CandidateRow>`
      select id, public_id, org_id, coalesce(namespace_id, space_id) as namespace_id,
             run_id, target_type, payload, confidence, evidence_ids, status
      from candidates
      where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toCandidate(row);
  }

  async listCandidatesForNamespace(input: {
    orgId: Id;
    namespaceId: Id;
    status: Candidate["status"] | undefined;
    targetType?: string | undefined;
    minConfidence?: number | undefined;
    maxConfidence?: number | undefined;
    limit: number;
  }): Promise<Candidate[]> {
    const result = await sql<CandidateRow>`
      select id, public_id, org_id, coalesce(namespace_id, space_id) as namespace_id,
             run_id, target_type, payload, confidence, evidence_ids, status
      from candidates
      where org_id = ${input.orgId}
        and coalesce(namespace_id, space_id) = ${input.namespaceId}
        ${input.status === undefined ? sql`` : sql`and status = ${input.status}`}
        ${input.targetType === undefined ? sql`` : sql`and target_type = ${input.targetType}`}
        ${
          input.minConfidence === undefined
            ? sql``
            : sql`and confidence >= ${input.minConfidence}`
        }
        ${
          input.maxConfidence === undefined
            ? sql``
            : sql`and confidence <= ${input.maxConfidence}`
        }
      order by id
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map(toCandidate);
  }

  async setCandidateStatus(id: Id, status: Candidate["status"]): Promise<void> {
    await sql`update candidates set status = ${status} where id = ${id}`.execute(this.db);
  }
}

function toCandidate(row: CandidateRow): Candidate {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    runId: Number(row.run_id),
    targetType: row.target_type as CandidateTarget,
    payload: row.payload,
    confidence: row.confidence === null ? null : Number(row.confidence),
    evidenceIds: row.evidence_ids.map(Number),
    status: row.status as Candidate["status"],
  };
}
