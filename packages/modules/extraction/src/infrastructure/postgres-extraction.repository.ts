import { sql, type Transaction } from "kysely";
import {
  AppError,
  createId,
  withTransaction,
  type Database,
  type Db,
} from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type {
  BlockOutputSnapshot,
  Candidate,
  CandidateEvidence,
  CandidatePublication,
  CandidateTarget,
  CandidateValidationError,
  CandidateView,
  ExtractionBlock,
  ExtractionBlockStatus,
  ExtractionRun,
  ExtractionStatus,
  OutputSnapshotRef,
  SourceCandidateView,
} from "../domain/extraction.js";
import { canonicalHash, hashPayload } from "../application/extraction-output.js";
import type {
  BlockClaimInput,
  BlockSettleInput,
  CandidateEditInput,
  CandidateListFilter,
  CandidateRunListFilter,
  ExtractionRepository,
  NewCandidate,
  NewRunInput,
  PassageRecord,
  PrepareRetryResult,
  PublicationRecordInput,
  RunPatch,
  VersionTarget,
} from "../application/ports.js";

type Executor = Db | Transaction<Database>;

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
  model_profile_id: string | null;
  effective_ontology_version_id: string | null;
  max_input_chars: number;
  retry_count: number;
  run_snapshot: Record<string, unknown>;
  output_snapshot_ref: OutputSnapshotRef | null;
  document_public_id: string;
  document_title: string;
  document_version_public_id: string;
  model_profile_public_id: string | null;
  effective_ontology_public_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface BlockRow {
  id: string;
  run_id: string;
  block_index: number;
  input_hash: string;
  passage_ids: string[];
  status: string;
  attempt: number;
  error: string;
  output_snapshot: BlockOutputSnapshot | null;
  output_content_hash: string | null;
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
  version: number;
  validation_errors: CandidateValidationError[];
  edited_by: string | null;
  edited_at: Date | null;
  effective_ontology_version_id: string | null;
  run_public_id: string;
  edited_by_public_id: string | null;
  effective_ontology_public_id: string | null;
  created_by: string | null;
}

const CANDIDATE_COLUMNS = sql`
  c.id, c.public_id, c.org_id, c.namespace_id, c.run_id, c.target_type, c.payload,
  c.confidence, c.evidence_ids, c.status, c.version, c.validation_errors,
  c.edited_by, c.edited_at, c.effective_ontology_version_id,
  r.public_id as run_public_id,
  u.public_id as edited_by_public_id,
  eov.public_id as effective_ontology_public_id,
  r.created_by
`;

const CANDIDATE_FROM = sql`
  from candidates c
  join extraction_runs r on r.id = c.run_id
  left join users u on u.id = c.edited_by
  left join ontology_effective_versions eov on eov.id = c.effective_ontology_version_id
`;

const RUN_COLUMNS = sql`
  r.id, r.public_id, r.org_id, r.namespace_id, r.graph_id, r.document_id, r.document_version_id,
  r.pipeline_version, r.prompt_version, r.status, r.block_total, r.block_done,
  r.failed_blocks, r.failures, r.error, r.created_at, r.updated_at,
  r.model_profile_id, r.effective_ontology_version_id, r.max_input_chars, r.retry_count,
  r.run_snapshot, r.output_snapshot_ref,
  d.public_id as document_public_id, d.title as document_title,
  dv.public_id as document_version_public_id,
  mp.public_id as model_profile_public_id,
  eov.public_id as effective_ontology_public_id
`;

const RUN_FROM = sql`
  from extraction_runs r
  join documents d on d.id = r.document_id
  join document_versions dv on dv.id = r.document_version_id
  left join model_profiles mp on mp.id = r.model_profile_id
  left join ontology_effective_versions eov on eov.id = r.effective_ontology_version_id
`;

function toRun(row: RunRow, blocks: ExtractionBlock[]): ExtractionRun {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    graphId: Number(row.graph_id),
    documentId: Number(row.document_id),
    documentPublicId: row.document_public_id,
    documentVersionId: Number(row.document_version_id),
    documentVersionPublicId: row.document_version_public_id,
    documentTitle: row.document_title,
    pipelineVersion: row.pipeline_version,
    promptVersion: row.prompt_version,
    modelProfileId: row.model_profile_id === null ? null : Number(row.model_profile_id),
    modelProfilePublicId: row.model_profile_public_id,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    effectiveOntologyPublicId: row.effective_ontology_public_id,
    status: row.status as ExtractionStatus,
    blockTotal: row.block_total,
    blockDone: row.block_done,
    failedBlocks: row.failed_blocks,
    failures: row.failures,
    error: row.error,
    maxInputChars: row.max_input_chars,
    retryCount: row.retry_count,
    runSnapshot: row.run_snapshot,
    outputSnapshotRef: row.output_snapshot_ref,
    blocks,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toBlock(row: BlockRow): ExtractionBlock {
  return {
    id: Number(row.id),
    runId: Number(row.run_id),
    blockIndex: row.block_index,
    inputHash: row.input_hash,
    passageIds: row.passage_ids.map(Number),
    status: row.status as ExtractionBlockStatus,
    attempt: row.attempt,
    error: row.error,
    outputSnapshot: row.output_snapshot,
    outputContentHash: row.output_content_hash,
  };
}

export class PostgresExtractionRepository implements ExtractionRepository {
  constructor(private readonly db: Db) {}

  async createRun(input: NewRunInput): Promise<{ run: ExtractionRun; created: boolean }> {
    const blocks = input.blocks ?? [];
    const allSkipped = blocks.length > 0 && blocks.every((block) => block.status === "skipped_budget");
    const status = input.status ?? (allSkipped ? "budget_exceeded" : "queued");
    const error = input.error ?? (allSkipped ? "input_budget_exceeded" : "");
    const profileId = input.modelProfileId ?? null;
    return withTransaction(this.db, async (trx) => {
      const inserted = await sql<{ id: string }>`
        insert into extraction_runs (
          public_id, org_id, namespace_id, graph_id, document_id, document_version_id,
          pipeline_version, prompt_version, created_by, model_profile_id,
          effective_ontology_version_id, max_input_chars, run_snapshot, status, error, block_total
        )
        values (
          ${createId()}, ${input.orgId}, ${input.namespaceId},
          ${input.graphId},
          ${input.documentId}, ${input.documentVersionId}, ${input.pipelineVersion},
          ${input.promptVersion}, ${input.createdBy ?? null}, ${profileId},
          ${input.effectiveOntologyVersionId ?? null}, ${input.maxInputChars ?? 200000},
          ${JSON.stringify(input.runSnapshot ?? {})}::jsonb, ${status}, ${error}, ${blocks.length}
        )
        on conflict (document_version_id, pipeline_version, prompt_version, model_profile_id) do nothing
        returning id
      `.execute(trx);
      const insertedRow = inserted.rows[0];
      if (insertedRow !== undefined) {
        const runId = Number(insertedRow.id);
        for (const block of blocks) {
          await sql`
            insert into extraction_run_blocks (run_id, block_index, input_hash, passage_ids, status)
            values (${runId}, ${block.blockIndex}, ${block.inputHash}, ${block.passageIds}, ${block.status})
          `.execute(trx);
        }
        const run = await this.loadRun(trx, runId);
        return { run, created: true };
      }
      const existing = await sql<{ id: string }>`
        select id from extraction_runs
        where document_version_id = ${input.documentVersionId}
          and pipeline_version = ${input.pipelineVersion}
          and prompt_version = ${input.promptVersion}
          and model_profile_id is not distinct from ${profileId}
      `.execute(trx);
      const row = existing.rows[0];
      if (row === undefined) {
        throw new Error("extraction run upsert lost its row");
      }
      return { run: await this.loadRun(trx, Number(row.id)), created: false };
    });
  }

  async findRun(orgId: Id, publicId: string): Promise<ExtractionRun | undefined> {
    const result = await sql<RunRow>`
      select ${RUN_COLUMNS} ${RUN_FROM}
      where r.org_id = ${orgId} and r.public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toRun(row, await this.listBlocks(Number(row.id)));
  }

  async findRunById(id: Id): Promise<ExtractionRun | undefined> {
    return this.loadRunOptional(this.db, id);
  }

  async listRuns(input: {
    orgId: Id;
    graphId: Id;
    cursor?: Id;
    limit: number;
  }): Promise<{ items: ExtractionRun[]; nextCursor: string | null }> {
    const result = await sql<RunRow>`
      select ${RUN_COLUMNS} ${RUN_FROM}
      where r.org_id = ${input.orgId} and r.graph_id = ${input.graphId}
        ${input.cursor === undefined ? sql`` : sql`and r.id < ${input.cursor}`}
      order by r.id desc
      limit ${input.limit + 1}
    `.execute(this.db);
    const overflow = result.rows.length > input.limit;
    const rows = result.rows.slice(0, input.limit);
    const items = await Promise.all(
      rows.map(async (row) => toRun(row, await this.listBlocks(Number(row.id)))),
    );
    const last = rows[rows.length - 1];
    return { items, nextCursor: overflow && last !== undefined ? last.id : null };
  }

  async resolveVersionTargets(input: {
    orgId: Id;
    namespaceId: Id;
    graphId: Id;
    documentPublicIds: string[] | undefined;
    versionPublicIds: string[] | undefined;
  }): Promise<VersionTarget[]> {
    const ids = input.documentPublicIds;
    const versionIds = input.versionPublicIds;
    const result = await sql<TargetRow>`
      select d.id as document_id, d.public_id as document_public_id, d.title as document_title,
             dv.id as version_id, dv.public_id as version_public_id, dv.content_hash,
             eov.id as eov_id, eov.public_id as eov_public_id, eov.content_hash as eov_content_hash
      from documents d
      join document_versions dv on ${
        versionIds === undefined
          ? sql`dv.id = d.current_version_id`
          : sql`dv.document_id = d.id and dv.public_id = any(${versionIds}::text[])`
      }
      left join knowledge_graphs g on g.id = ${input.graphId}
      left join ontology_effective_versions eov on eov.id = g.ontology_binding_id
      where d.org_id = ${input.orgId}
        and d.namespace_id = ${input.namespaceId}
        and dv.namespace_id = ${input.namespaceId}
        and d.status = 'active'
        and d.deleted_at is null
        and dv.parse_status = 'parsed'
        and dv.status = 'active'
        ${ids === undefined ? sql`` : sql`and d.public_id = any(${ids}::text[])`}
      order by d.id, dv.id
    `.execute(this.db);
    return result.rows.map(toTarget);
  }

  async findVersionTarget(input: {
    orgId: Id;
    namespaceId: Id;
    graphId: Id;
    versionId: Id;
  }): Promise<VersionTarget | undefined> {
    const result = await sql<TargetRow>`
      select d.id as document_id, d.public_id as document_public_id, d.title as document_title,
             dv.id as version_id, dv.public_id as version_public_id, dv.content_hash,
             eov.id as eov_id, eov.public_id as eov_public_id, eov.content_hash as eov_content_hash
      from document_versions dv
      join documents d on d.id = dv.document_id
      left join knowledge_graphs g on g.id = ${input.graphId}
      left join ontology_effective_versions eov on eov.id = g.ontology_binding_id
      where dv.id = ${input.versionId}
        and d.org_id = ${input.orgId}
        and d.namespace_id = ${input.namespaceId}
        and dv.org_id = ${input.orgId}
        and dv.namespace_id = ${input.namespaceId}
        and d.status = 'active'
        and d.deleted_at is null
        and d.current_version_id = dv.id
        and dv.parse_status = 'parsed'
        and dv.status = 'active'
      limit 1
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toTarget(row);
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
        and namespace_id = ${input.namespaceId}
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

  async listBlocks(runId: Id): Promise<ExtractionBlock[]> {
    return this.listBlocksIn(this.db, runId);
  }

  async claimBlock(input: BlockClaimInput): Promise<boolean> {
    const claimed = await sql<{ id: string }>`
      update extraction_run_blocks
      set status = 'running', updated_at = now()
      where run_id = ${input.runId}
        and block_index = ${input.blockIndex}
        and input_hash = ${input.inputHash}
        and attempt = ${input.attempt}
        and status = 'queued'
      returning id
    `.execute(this.db);
    if (claimed.rows[0] === undefined) {
      return false;
    }
    await sql`
      update extraction_runs set status = 'running', updated_at = now()
      where id = ${input.runId} and status = 'queued'
    `.execute(this.db);
    return true;
  }

  async settleBlock(input: BlockSettleInput): Promise<void> {
    await withTransaction(this.db, async (trx) => {
      // Serialize aggregate refreshes: concurrent settles wait on the run row.
      await sql`select id from extraction_runs where id = ${input.runId} for update`.execute(trx);
      await sql`
        update extraction_run_blocks
        set status = ${input.status},
            error = ${input.error ?? ""},
            output_snapshot = ${JSON.stringify(input.outputSnapshot)}::jsonb,
            output_content_hash = ${input.outputContentHash},
            updated_at = now()
        where run_id = ${input.runId}
          and block_index = ${input.blockIndex}
          and input_hash = ${input.inputHash}
          and attempt = ${input.attempt}
          and status = 'running'
      `.execute(trx);
      await this.refreshIn(trx, input.runId);
    });
  }

  async refreshRun(runId: Id): Promise<ExtractionRun> {
    return withTransaction(this.db, async (trx) => {
      await sql`select id from extraction_runs where id = ${runId} for update`.execute(trx);
      return this.refreshIn(trx, runId);
    });
  }

  async prepareRetry(runId: Id): Promise<PrepareRetryResult> {
    return withTransaction(this.db, async (trx) => {
      const locked = await sql<{ status: string }>`
        select status from extraction_runs where id = ${runId} for update
      `.execute(trx);
      const status = locked.rows[0]?.status;
      if (status !== "failed" && status !== "budget_exceeded") {
        return { kind: "not_retryable" };
      }
      const requeuedRows = await sql<BlockRow>`
        select id, run_id, block_index, input_hash, passage_ids, status, attempt, error,
               output_snapshot, output_content_hash
        from extraction_run_blocks
        where run_id = ${runId} and status in ('failed', 'skipped_budget')
        order by block_index
        for update
      `.execute(trx);
      if (requeuedRows.rows.length === 0) {
        return { kind: "no_blocks" };
      }
      await sql`
        update extraction_run_blocks
        set status = 'queued', attempt = attempt + 1, error = '',
            output_snapshot = null, output_content_hash = null, updated_at = now()
        where run_id = ${runId} and status in ('failed', 'skipped_budget')
      `.execute(trx);
      await sql`
        update extraction_runs
        set retry_count = retry_count + 1, status = 'queued', error = '',
            failures = '[]'::jsonb, failed_blocks = '{}',
            output_snapshot_ref = null,
            block_done = (
              select count(*) from extraction_run_blocks
              where run_id = ${runId} and status = 'succeeded'
            ),
            updated_at = now()
        where id = ${runId}
      `.execute(trx);
      const run = await this.loadRun(trx, runId);
      const requeued = requeuedRows.rows.map((row) => ({
        ...toBlock(row),
        status: "queued" as const,
        attempt: row.attempt + 1,
        error: "",
        outputSnapshot: null,
        outputContentHash: null,
      }));
      return { kind: "ok", run, requeued };
    });
  }

  async insertCandidates(run: ExtractionRun, candidates: NewCandidate[]): Promise<number> {
    let inserted = 0;
    for (const candidate of candidates) {
      const result = await sql`
        insert into candidates (
          public_id, org_id, namespace_id, run_id, target_type, payload,
          payload_hash, confidence, evidence_ids, validation_errors,
          effective_ontology_version_id
        )
        values (
          ${createId()}, ${run.orgId}, ${run.namespaceId},
          ${run.id},
          ${candidate.targetType}, ${JSON.stringify(candidate.payload)}::jsonb,
          ${candidate.payloadHash}, ${candidate.confidence}, ${candidate.evidenceIds},
          ${JSON.stringify(candidate.validationErrors)}::jsonb,
          ${candidate.effectiveOntologyVersionId}
        )
        on conflict (run_id, target_type, payload_hash) do nothing
      `.execute(this.db);
      inserted += Number(result.numAffectedRows ?? 0);
    }
    return inserted;
  }

  async listCandidates(runId: Id): Promise<Candidate[]> {
    const result = await sql<CandidateRow>`
      select ${CANDIDATE_COLUMNS} ${CANDIDATE_FROM}
      where c.run_id = ${runId}
      order by c.id
    `.execute(this.db);
    return result.rows.map(toCandidate);
  }

  async listCandidatesPage(
    runId: Id,
    filter: CandidateRunListFilter,
  ): Promise<{ items: Candidate[]; nextCursor: string | null }> {
    const result = await sql<CandidateRow>`
      select ${CANDIDATE_COLUMNS} ${CANDIDATE_FROM}
      where c.run_id = ${runId}
        ${filter.status === undefined ? sql`` : sql`and c.status = ${filter.status}`}
        ${filter.targetType === undefined ? sql`` : sql`and c.target_type = ${filter.targetType}`}
        ${
          filter.hasValidationErrors === undefined
            ? sql``
            : filter.hasValidationErrors
              ? sql`and jsonb_array_length(c.validation_errors) > 0`
              : sql`and jsonb_array_length(c.validation_errors) = 0`
        }
        ${filter.cursor === undefined ? sql`` : sql`and c.id > ${filter.cursor}`}
      order by c.id
      limit ${filter.limit + 1}
    `.execute(this.db);
    const overflow = result.rows.length > filter.limit;
    const rows = result.rows.slice(0, filter.limit);
    const last = rows[rows.length - 1];
    return {
      items: rows.map(toCandidate),
      nextCursor: overflow && last !== undefined ? last.id : null,
    };
  }

  async findCandidateByPublicId(orgId: Id, publicId: string): Promise<Candidate | undefined> {
    const result = await sql<CandidateRow>`
      select ${CANDIDATE_COLUMNS} ${CANDIDATE_FROM}
      where c.org_id = ${orgId} and c.public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row === undefined ? undefined : toCandidate(row);
  }

  async findCandidateView(orgId: Id, publicId: string): Promise<CandidateView | undefined> {
    const candidate = await this.findCandidateByPublicId(orgId, publicId);
    if (candidate === undefined) {
      return undefined;
    }
    const evidence = await this.evidenceByIds(orgId, candidate.namespaceId, candidate.evidenceIds);
    return {
      ...candidate,
      evidence: candidate.evidenceIds.flatMap((id) => {
        const item = evidence.get(id);
        return item === undefined ? [] : [item];
      }),
    };
  }

  async listCandidatesForNamespace(
    filter: CandidateListFilter,
  ): Promise<{ items: Candidate[]; nextCursor: string | null }> {
    const result = await sql<CandidateRow>`
      select ${CANDIDATE_COLUMNS} ${CANDIDATE_FROM}
      where c.org_id = ${filter.orgId}
        and c.namespace_id = ${filter.namespaceId}
        ${filter.status === undefined ? sql`` : sql`and c.status = ${filter.status}`}
        ${filter.targetType === undefined ? sql`` : sql`and c.target_type = ${filter.targetType}`}
        ${
          filter.hasValidationErrors === undefined
            ? sql``
            : filter.hasValidationErrors
              ? sql`and jsonb_array_length(c.validation_errors) > 0`
              : sql`and jsonb_array_length(c.validation_errors) = 0`
        }
        ${
          filter.minConfidence === undefined
            ? sql``
            : sql`and c.confidence >= ${filter.minConfidence}`
        }
        ${
          filter.maxConfidence === undefined
            ? sql``
            : sql`and c.confidence <= ${filter.maxConfidence}`
        }
        ${filter.cursor === undefined ? sql`` : sql`and c.id > ${filter.cursor}`}
      order by c.id
      limit ${filter.limit + 1}
    `.execute(this.db);
    const overflow = result.rows.length > filter.limit;
    const rows = result.rows.slice(0, filter.limit);
    const last = rows[rows.length - 1];
    return {
      items: rows.map(toCandidate),
      nextCursor: overflow && last !== undefined ? last.id : null,
    };
  }

  async setCandidateStatus(id: Id, status: Candidate["status"]): Promise<void> {
    await sql`update candidates set status = ${status} where id = ${id}`.execute(this.db);
  }

  async setValidationErrors(id: Id, errors: CandidateValidationError[]): Promise<void> {
    await sql`
      update candidates set validation_errors = ${JSON.stringify(errors)}::jsonb where id = ${id}
    `.execute(this.db);
  }

  async editCandidate(input: CandidateEditInput): Promise<Candidate> {
    return withTransaction(this.db, async (trx) => {
      const locked = await sql<CandidateRow>`
        select ${CANDIDATE_COLUMNS} ${CANDIDATE_FROM}
        where c.id = ${input.candidateId}
          and c.org_id = ${input.orgId}
          and c.namespace_id = ${input.namespaceId}
        for update of c
      `.execute(trx);
      const row = locked.rows[0];
      if (row === undefined) {
        throw new AppError("not_found", 404, "candidate not found");
      }
      if (row.status !== "proposed" && row.status !== "under_review" && row.status !== "conflicted") {
        throw new AppError("candidate_not_editable", 409, "candidate_not_editable");
      }
      if (row.version !== input.version) {
        throw new AppError("candidate_version_conflict", 409, "candidate_version_conflict");
      }
      const payloadHash = hashPayload(row.target_type, input.payload);
      const conflict = await sql<{ id: string }>`
        select id from candidates
        where namespace_id = ${input.namespaceId}
          and target_type = ${row.target_type}
          and payload_hash = ${payloadHash}
          and id <> ${input.candidateId}
          and status <> 'rejected'
        limit 1
      `.execute(trx);
      if (conflict.rows[0] !== undefined) {
        throw new AppError("candidate_payload_conflict", 409, "candidate_payload_conflict");
      }
      const newVersion = row.version + 1;
      try {
        await sql`
          insert into candidate_edits (candidate_id, version, payload, reason, edited_by)
          values (
            ${input.candidateId}, ${newVersion}, ${JSON.stringify(input.payload)}::jsonb,
            ${input.reason ?? ""}, ${input.editedBy}
          )
        `.execute(trx);
        await sql`
          update candidates
          set payload = ${JSON.stringify(input.payload)}::jsonb,
              payload_hash = ${payloadHash},
              version = ${newVersion},
              edited_by = ${input.editedBy},
              edited_at = now(),
              validation_errors = '[]'::jsonb,
              evidence_ids = ${input.evidenceIds},
              effective_ontology_version_id = ${input.validation.effectiveOntologyVersionId}
          where id = ${input.candidateId}
        `.execute(trx);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new AppError("candidate_payload_conflict", 409, "candidate_payload_conflict");
        }
        throw error;
      }
      const updated = await sql<CandidateRow>`
        select ${CANDIDATE_COLUMNS} ${CANDIDATE_FROM} where c.id = ${input.candidateId}
      `.execute(trx);
      const updatedRow = updated.rows[0];
      if (updatedRow === undefined) {
        throw new Error("candidate edit lost its row");
      }
      return toCandidate(updatedRow);
    });
  }

  async recordPublications(records: PublicationRecordInput[]): Promise<void> {
    for (const record of records) {
      await sql`
        insert into candidate_publications (
          candidate_id, target_type, target_id, target_public_id, link_kind, publish_record_id
        )
        values (
          ${record.candidateId}, ${record.targetType}, ${record.targetId},
          ${record.targetPublicId}, ${record.linkKind}, ${record.publishRecordId}
        )
        on conflict (candidate_id, target_type, target_id, link_kind) do nothing
      `.execute(this.db);
    }
  }

  async listPublications(candidateId: Id): Promise<CandidatePublication[]> {
    const result = await sql<{
      target_type: string;
      target_id: string;
      target_public_id: string;
      link_kind: string;
      publish_record_id: string | null;
      publish_record_public_id: string | null;
      created_at: Date;
    }>`
      select cp.target_type, cp.target_id, cp.target_public_id, cp.link_kind,
             cp.publish_record_id, pr.public_id as publish_record_public_id, cp.created_at
      from candidate_publications cp
      left join publish_records pr on pr.id = cp.publish_record_id
      where cp.candidate_id = ${candidateId}
      order by cp.id
    `.execute(this.db);
    return result.rows.map((row) => ({
      targetType: row.target_type as CandidateTarget,
      targetId: Number(row.target_id),
      targetPublicId: row.target_public_id,
      linkKind: row.link_kind as CandidatePublication["linkKind"],
      publishRecordId: row.publish_record_id === null ? null : Number(row.publish_record_id),
      publishRecordPublicId: row.publish_record_public_id,
      createdAt: row.created_at,
    }));
  }

  async listSourceCandidates(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: CandidateTarget;
    targetPublicId: string;
  }): Promise<SourceCandidateView[]> {
    const result = await sql<{
      candidate_public_id: string;
      run_public_id: string;
      target_type: string;
      target_public_id: string;
      link_kind: string;
      publish_record_public_id: string | null;
      created_at: Date;
    }>`
      select c.public_id as candidate_public_id, r.public_id as run_public_id,
             cp.target_type, cp.target_public_id, cp.link_kind,
             pr.public_id as publish_record_public_id, cp.created_at
      from candidate_publications cp
      join candidates c on c.id = cp.candidate_id
      join extraction_runs r on r.id = c.run_id
      left join publish_records pr on pr.id = cp.publish_record_id
      where c.org_id = ${input.orgId}
        and c.namespace_id = ${input.namespaceId}
        and cp.target_type = ${input.targetType}
        and cp.target_public_id = ${input.targetPublicId}
      order by cp.id
    `.execute(this.db);
    return result.rows.map((row) => ({
      candidatePublicId: row.candidate_public_id,
      runPublicId: row.run_public_id,
      targetType: row.target_type as CandidateTarget,
      targetPublicId: row.target_public_id,
      linkKind: row.link_kind as SourceCandidateView["linkKind"],
      publishRecordPublicId: row.publish_record_public_id,
      createdAt: row.created_at,
    }));
  }

  async evidenceByIds(orgId: Id, namespaceId: Id, ids: Id[]): Promise<Map<Id, CandidateEvidence>> {
    const map = new Map<Id, CandidateEvidence>();
    if (ids.length === 0) {
      return map;
    }
    const result = await sql<{
      id: string;
      public_id: string;
      content: string;
      page: number | null;
      document_public_id: string | null;
    }>`
      select ev.id, ev.public_id, ev.content, ev.page, d.public_id as document_public_id
      from evidences ev
      left join documents d on d.id = ev.document_id
      where ev.org_id = ${orgId}
        and ev.namespace_id = ${namespaceId}
        and ev.status = 'active'
        and ev.id = any(${ids}::bigint[])
    `.execute(this.db);
    for (const row of result.rows) {
      map.set(Number(row.id), {
        publicId: row.public_id,
        content: row.content,
        page: row.page,
        documentId: row.document_public_id,
      });
    }
    return map;
  }

  private async loadRunOptional(executor: Executor, id: Id): Promise<ExtractionRun | undefined> {
    const result = await sql<RunRow>`
      select ${RUN_COLUMNS} ${RUN_FROM} where r.id = ${id}
    `.execute(executor);
    const row = result.rows[0];
    return row === undefined ? undefined : toRun(row, await this.listBlocksIn(executor, id));
  }

  private async loadRun(executor: Executor, id: Id): Promise<ExtractionRun> {
    const run = await this.loadRunOptional(executor, id);
    if (run === undefined) {
      throw new Error("extraction run row missing");
    }
    return run;
  }

  private async listBlocksIn(executor: Executor, runId: Id): Promise<ExtractionBlock[]> {
    const result = await sql<BlockRow>`
      select id, run_id, block_index, input_hash, passage_ids, status, attempt, error,
             output_snapshot, output_content_hash
      from extraction_run_blocks
      where run_id = ${runId}
      order by block_index
    `.execute(executor);
    return result.rows.map(toBlock);
  }

  /** Recomputes aggregates from block rows; caller holds the run row lock. */
  private async refreshIn(trx: Transaction<Database>, runId: Id): Promise<ExtractionRun> {
    const blocks = await this.listBlocksIn(trx, runId);
    const failed = blocks.filter((block) => block.status === "failed");
    const skipped = blocks.filter((block) => block.status === "skipped_budget").length;
    const pending = blocks.filter(
      (block) => block.status === "queued" || block.status === "running",
    ).length;
    const done = blocks.filter((block) => block.status === "succeeded").length;
    const failures: unknown[] = [];
    for (const block of blocks) {
      if (block.status === "failed") {
        failures.push({ block: block.blockIndex, error: block.error });
      } else if (block.status === "skipped_budget") {
        failures.push({ block: block.blockIndex, error: "skipped_budget" });
      } else if (
        block.status === "succeeded" &&
        block.outputSnapshot !== null &&
        block.outputSnapshot.parsed.failures.length > 0
      ) {
        failures.push({ block: block.blockIndex, failures: block.outputSnapshot.parsed.failures });
      }
    }
    let status: ExtractionStatus;
    let error: string;
    if (pending > 0) {
      status = "running";
      error = "";
    } else if (failed.length > 0) {
      status = "failed";
      error = failed.length === blocks.length - skipped ? "all blocks failed" : "some blocks failed";
    } else if (skipped > 0) {
      status = "budget_exceeded";
      error = "input_budget_exceeded";
    } else {
      status = "succeeded";
      error = "";
    }
    const refBlocks = blocks.map((block) => ({
      block_index: block.blockIndex,
      input_hash: block.inputHash,
      status: block.status,
      output_content_hash: block.outputContentHash,
    }));
    const ref: OutputSnapshotRef = {
      schema_version: 1,
      storage: "block_rows",
      content_hash: canonicalHash(refBlocks),
      blocks: refBlocks,
    };
    await sql`
      update extraction_runs
      set status = ${status},
          block_total = ${blocks.length},
          block_done = ${done},
          failed_blocks = ${failed.map((block) => block.blockIndex)},
          failures = ${JSON.stringify(failures)}::jsonb,
          error = ${error},
          output_snapshot_ref = ${JSON.stringify(ref)}::jsonb,
          updated_at = now()
      where id = ${runId}
    `.execute(trx);
    return this.loadRun(trx, runId);
  }
}

interface TargetRow {
  document_id: string;
  document_public_id: string;
  document_title: string;
  version_id: string;
  version_public_id: string;
  content_hash: string;
  eov_id: string | null;
  eov_public_id: string | null;
  eov_content_hash: string | null;
}

function toTarget(row: TargetRow): VersionTarget {
  return {
    documentId: Number(row.document_id),
    documentPublicId: row.document_public_id,
    documentTitle: row.document_title,
    versionId: Number(row.version_id),
    versionPublicId: row.version_public_id,
    contentHash: row.content_hash,
    effectiveOntologyVersionId: row.eov_id === null ? null : Number(row.eov_id),
    effectiveOntologyPublicId: row.eov_public_id,
    effectiveOntologyContentHash: row.eov_content_hash,
  };
}

function toCandidate(row: CandidateRow): Candidate {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    runId: Number(row.run_id),
    runPublicId: row.run_public_id,
    targetType: row.target_type as CandidateTarget,
    payload: row.payload,
    confidence: row.confidence === null ? null : Number(row.confidence),
    evidenceIds: row.evidence_ids.map(Number),
    status: row.status as Candidate["status"],
    version: row.version,
    validationErrors: row.validation_errors,
    editedBy: row.edited_by === null ? null : Number(row.edited_by),
    editedByPublicId: row.edited_by_public_id,
    editedAt: row.edited_at,
    effectiveOntologyVersionId:
      row.effective_ontology_version_id === null ? null : Number(row.effective_ontology_version_id),
    effectiveOntologyPublicId: row.effective_ontology_public_id,
    createdBy: row.created_by === null ? null : Number(row.created_by),
  };
}