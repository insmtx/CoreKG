import { sql } from "kysely";
import { createId, type Db, type StepArtifact } from "@corekg/framework";
import type {
  CreateRunInput,
  InsertProfileInput,
  ListRunsInput,
  LockedVersionForStart,
  PipelineRepository,
  RunListRow,
  Trx,
} from "../application/ports.js";
import type { ContentKind, ProcessingProfile, ProfilePurpose, StageSpec } from "../domain/profile.js";
import type {
  PipelineRun,
  PipelineStep,
  RunStatus,
  StepAttempt,
  StepAttemptStatus,
  StepStatus,
} from "../domain/run.js";

/** Execution lease granted to a worker when an attempt starts (design §6.4). */
const ATTEMPT_LEASE_INTERVAL = "5 minutes";

interface ProfileRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  name: string;
  version: number;
  purpose: ProfilePurpose;
  content_kind: ContentKind;
  stages: StageSpec[];
  corpus_governance: unknown;
  is_default: boolean;
  status: "active" | "archived";
}

interface RunRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  document_id: string;
  document_version_id: string;
  profile_id: string;
  profile_version: number;
  status: RunStatus;
  current_step: number;
  error: string;
  origin: PipelineRun["origin"];
  idempotency_key: string;
  fence_token: string | number;
  plan_snapshot: unknown;
  started_at: Date;
  finished_at: Date | null;
}

interface StepRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  run_id: string;
  step_no: number;
  kind: PipelineStep["kind"];
  plugin: string;
  plugin_version: string;
  config: unknown;
  config_hash: string;
  status: StepStatus;
  input_ref: unknown;
  output_ref: unknown;
  error: string;
  started_at: Date | null;
  finished_at: Date | null;
  attempt_count: number;
  lease_expires_at: Date | null;
}

interface ArtifactRow {
  key: string;
  type: string;
  schema_version: string;
  cardinality: StepArtifact["cardinality"];
  value: unknown;
}

interface AttemptRow {
  id: string;
  step_id: string;
  attempt_no: number;
  status: StepAttemptStatus;
  error: string;
  started_at: Date;
  finished_at: Date | null;
  lease_expires_at: Date | null;
}

const attemptOf = (row: AttemptRow): StepAttempt => ({
  id: Number(row.id),
  stepId: Number(row.step_id),
  attemptNo: row.attempt_no,
  status: row.status,
  error: row.error,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  leaseExpiresAt: row.lease_expires_at,
});

const profileOf = (row: ProfileRow): ProcessingProfile => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  name: row.name,
  version: row.version,
  purpose: row.purpose,
  contentKind: row.content_kind,
  stages: row.stages,
  isDefault: row.is_default,
  corpusGovernance: row.corpus_governance,
  status: row.status,
});

const runOf = (row: RunRow): PipelineRun => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  documentId: Number(row.document_id),
  documentVersionId: Number(row.document_version_id),
  profileId: Number(row.profile_id),
  profileVersion: row.profile_version,
  status: row.status,
  currentStep: row.current_step,
  error: row.error,
  origin: row.origin,
  idempotencyKey: row.idempotency_key,
  fenceToken: Number(row.fence_token),
  planSnapshot: row.plan_snapshot,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

interface RunListRowSql extends RunRow {
  profile_public_id: string;
  profile_name: string;
  document_public_id: string;
  document_title: string;
}

const runListRowOf = (row: RunListRowSql): RunListRow => ({
  run: runOf(row),
  profilePublicId: row.profile_public_id,
  profileName: row.profile_name,
  documentPublicId: row.document_public_id,
  documentTitle: row.document_title,
});

const stepOf = (row: StepRow): PipelineStep => ({
  id: Number(row.id),
  publicId: row.public_id,
  runId: Number(row.run_id),
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  stepNo: row.step_no,
  kind: row.kind,
  plugin: row.plugin,
  pluginVersion: row.plugin_version,
  config: row.config,
  configHash: row.config_hash,
  status: row.status,
  input: row.input_ref,
  output: row.output_ref,
  error: row.error,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  attemptCount: row.attempt_count,
  leaseExpiresAt: row.lease_expires_at,
});

function splitPlugin(value: string): { plugin: string; pluginVersion: string } {
  const at = value.lastIndexOf("@");
  if (at <= 0) {
    return { plugin: value, pluginVersion: "" };
  }
  return { plugin: value.slice(0, at), pluginVersion: value.slice(at + 1) };
}

export class PostgresPipelineRepository implements PipelineRepository {
  constructor(private readonly db: Db) {}

  async insertProfile(trx: Trx, input: InsertProfileInput): Promise<ProcessingProfile> {
    const result = await sql<ProfileRow>`
      insert into processing_profiles (
        public_id, org_id, namespace_id, name, version, purpose, content_kind, stages,
        corpus_governance, is_default, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.name},
        ${input.version}, ${input.purpose}, ${input.contentKind}, ${JSON.stringify(input.stages)}::jsonb,
        ${JSON.stringify(input.corpusGovernance ?? {})}::jsonb, ${input.isDefault},
        ${input.createdBy}
      )
      returning *
    `.execute(trx);
    return profileOf(result.rows[0]!);
  }

  async findProfileByPublicId(
    namespaceId: number,
    publicId: string,
  ): Promise<ProcessingProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from processing_profiles
      where namespace_id = ${namespaceId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : profileOf(result.rows[0]);
  }

  async findDefaultProfile(
    namespaceId: number,
    contentKind: ContentKind,
  ): Promise<ProcessingProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from processing_profiles
      where namespace_id = ${namespaceId}
        and content_kind = ${contentKind}
        and is_default = true and status = 'active'
      order by version desc
      limit 1
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : profileOf(result.rows[0]);
  }

  async listProfiles(namespaceId: number): Promise<ProcessingProfile[]> {
    const result = await sql<ProfileRow>`
      select * from processing_profiles
      where namespace_id = ${namespaceId}
      order by name asc, version desc
    `.execute(this.db);
    return result.rows.map(profileOf);
  }

  async nextProfileVersion(trx: Trx, namespaceId: number, name: string): Promise<number> {
    const result = await sql<{ next: number }>`
      select coalesce(max(version), 0) + 1 as next
      from processing_profiles
      where namespace_id = ${namespaceId} and name = ${name}
    `.execute(trx);
    return Number(result.rows[0]!.next);
  }

  async setDefault(
    trx: Trx,
    namespaceId: number,
    contentKind: ContentKind,
    profileId: number,
  ): Promise<void> {
    await sql`
      update processing_profiles set is_default = false
      where namespace_id = ${namespaceId}
        and content_kind = ${contentKind} and is_default = true
    `.execute(trx);
    await sql`
      update processing_profiles set is_default = true
      where id = ${profileId} and namespace_id = ${namespaceId}
    `.execute(trx);
  }

  async lockVersionForStart(
    trx: Trx,
    versionId: number,
  ): Promise<LockedVersionForStart | undefined> {
    const result = await sql<{
      org_id: string;
      namespace_id: string;
      document_id: string;
      pipeline_generation: string;
      content_kind: ContentKind;
    }>`
      select org_id, namespace_id, document_id, pipeline_generation, content_kind
      from document_versions
      where id = ${versionId}
      for update
    `.execute(trx);
    const row = result.rows[0];
    if (row === undefined) {
      return undefined;
    }
    return {
      orgId: Number(row.org_id),
      namespaceId: Number(row.namespace_id),
      documentId: Number(row.document_id),
      generation: Number(row.pipeline_generation),
      contentKind: row.content_kind,
    };
  }

  async bumpGeneration(trx: Trx, versionId: number): Promise<number> {
    const result = await sql<{ pipeline_generation: string }>`
      update document_versions
      set pipeline_generation = pipeline_generation + 1
      where id = ${versionId}
      returning pipeline_generation
    `.execute(trx);
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(`document version ${versionId} not found`);
    }
    return Number(row.pipeline_generation);
  }

  async cancelRunningRuns(trx: Trx, versionId: number, reason: string): Promise<number> {
    const result = await sql`
      update pipeline_runs set status = 'canceled', error = ${reason}, finished_at = now()
      where document_version_id = ${versionId} and status = 'running'
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0);
  }

  async createRun(trx: Trx, input: CreateRunInput): Promise<PipelineRun> {
    const inserted = await sql<RunRow>`
      insert into pipeline_runs (
        public_id, org_id, namespace_id, document_id, document_version_id,
        profile_id, profile_version, origin, idempotency_key, fence_token, plan_snapshot
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId},
        ${input.documentId},
        ${input.documentVersionId}, ${input.profileId}, ${input.profileVersion},
        ${input.origin}, ${input.idempotencyKey}, ${input.fenceToken},
        ${JSON.stringify(input.planSnapshot ?? {})}::jsonb
      )
      on conflict (document_version_id, idempotency_key) do nothing
      returning *
    `.execute(trx);
    if (inserted.rows[0] !== undefined) {
      return runOf(inserted.rows[0]);
    }
    const existing = await sql<RunRow>`
      select * from pipeline_runs
      where document_version_id = ${input.documentVersionId}
        and idempotency_key = ${input.idempotencyKey}
    `.execute(trx);
    return runOf(existing.rows[0]!);
  }

  async createSteps(trx: Trx, runId: number, stages: StageSpec[]): Promise<PipelineStep[]> {
    const runResult = await sql<{
      org_id: string;
      namespace_id: string;
    }>`
      select org_id, namespace_id from pipeline_runs where id = ${runId}
    `.execute(trx);
    const run = runResult.rows[0];
    if (run === undefined) {
      throw new Error(`pipeline run ${runId} not found`);
    }
    const namespaceId = Number(run.namespace_id);
    const steps: PipelineStep[] = [];
    for (const [index, stage] of stages.entries()) {
      const { plugin, pluginVersion } = splitPlugin(stage.plugin);
      const inserted = await sql<StepRow>`
        insert into pipeline_steps (
          public_id, org_id, namespace_id, run_id, step_no, kind, plugin,
          plugin_version, config, config_hash, input_ref
        ) values (
          ${createId()}, ${Number(run.org_id)}, ${namespaceId}, ${runId},
          ${index + 1}, ${stage.kind}, ${plugin}, ${pluginVersion},
          ${JSON.stringify(stage.config)}::jsonb, ${stage.configHash ?? ""},
          ${JSON.stringify(stage.inputRef ?? {})}::jsonb
        )
        returning *
      `.execute(trx);
      steps.push(stepOf(inserted.rows[0]!));
    }
    return steps;
  }

  async findRunByPublicId(
    namespaceId: number,
    publicId: string,
  ): Promise<PipelineRun | undefined> {
    const result = await sql<RunRow>`
      select * from pipeline_runs
      where namespace_id = ${namespaceId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : runOf(result.rows[0]);
  }

  async findRunDetail(
    namespaceId: number,
    publicId: string,
  ): Promise<RunListRow | undefined> {
    const result = await sql<RunListRowSql>`
      select r.*, p.public_id as profile_public_id, p.name as profile_name,
        d.public_id as document_public_id, d.title as document_title
      from pipeline_runs r
      join processing_profiles p on p.id = r.profile_id
      join documents d on d.id = r.document_id
      where r.namespace_id = ${namespaceId} and r.public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : runListRowOf(result.rows[0]);
  }

  async listRuns(input: ListRunsInput): Promise<{ items: RunListRow[]; total: number }> {
    const status = input.status === undefined ? sql`` : sql`and r.status = ${input.status}`;
    const profile =
      input.profilePublicId === undefined
        ? sql``
        : sql`and p.public_id = ${input.profilePublicId}`;
    const document =
      input.documentPublicId === undefined
        ? sql``
        : sql`and d.public_id = ${input.documentPublicId}`;
    const rows = await sql<RunListRowSql>`
      select r.*, p.public_id as profile_public_id, p.name as profile_name,
        d.public_id as document_public_id, d.title as document_title
      from pipeline_runs r
      join processing_profiles p on p.id = r.profile_id
      join documents d on d.id = r.document_id
      where r.namespace_id = ${input.namespaceId} ${status} ${profile} ${document}
      order by r.started_at desc, r.id desc
      limit ${input.limit} offset ${input.offset}
    `.execute(this.db);
    const count = await sql<{ total: string | number }>`
      select count(*) as total
      from pipeline_runs r
      join processing_profiles p on p.id = r.profile_id
      join documents d on d.id = r.document_id
      where r.namespace_id = ${input.namespaceId} ${status} ${profile} ${document}
    `.execute(this.db);
    return {
      items: rows.rows.map(runListRowOf),
      total: Number(count.rows[0]?.total ?? 0),
    };
  }

  async findRunByIdempotencyKey(
    versionId: number,
    key: string,
  ): Promise<PipelineRun | undefined> {
    const result = await sql<RunRow>`
      select * from pipeline_runs
      where document_version_id = ${versionId} and idempotency_key = ${key}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : runOf(result.rows[0]);
  }

  async findRunById(runId: number): Promise<PipelineRun | undefined> {
    const result = await sql<RunRow>`
      select * from pipeline_runs where id = ${runId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : runOf(result.rows[0]);
  }

  async findSteps(runId: number): Promise<PipelineStep[]> {
    const result = await sql<StepRow>`
      select * from pipeline_steps
      where run_id = ${runId}
      order by step_no asc
    `.execute(this.db);
    return result.rows.map(stepOf);
  }

  async insertArtifacts(
    trx: Trx,
    runId: number,
    stepId: number | null,
    artifacts: StepArtifact[],
  ): Promise<void> {
    if (artifacts.length === 0) {
      return;
    }
    const runResult = await sql<{ org_id: string; namespace_id: string }>`
      select org_id, namespace_id from pipeline_runs where id = ${runId}
    `.execute(trx);
    const run = runResult.rows[0];
    if (run === undefined) {
      throw new Error(`pipeline run ${runId} not found`);
    }
    for (const artifact of artifacts) {
      await sql`
        insert into pipeline_artifacts (
          public_id, org_id, namespace_id, run_id, step_id,
          "key", type, schema_version, cardinality, value
        ) values (
          ${createId()}, ${Number(run.org_id)}, ${Number(run.namespace_id)}, ${runId}, ${stepId},
          ${artifact.key}, ${artifact.type}, ${artifact.schema_version}, ${artifact.cardinality},
          ${JSON.stringify(artifact.value ?? null)}::jsonb
        )
      `.execute(trx);
    }
  }

  async findArtifacts(runId: number, trx?: Trx): Promise<StepArtifact[]> {
    const result = await sql<ArtifactRow>`
      select "key", type, schema_version, cardinality, value
      from pipeline_artifacts
      where run_id = ${runId}
      order by id asc
    `.execute(trx ?? this.db);
    return result.rows.map((row) => ({
      key: row.key,
      type: row.type,
      schema_version: row.schema_version,
      cardinality: row.cardinality,
      value: row.value,
    }));
  }

  async updateStepInput(trx: Trx, stepId: number, input: unknown): Promise<void> {
    await sql`
      update pipeline_steps set input_ref = ${JSON.stringify(input ?? {})}::jsonb
      where id = ${stepId}
    `.execute(trx);
  }

  async markStepRunning(trx: Trx, stepId: number): Promise<void> {
    const step = await sql<{ run_id: string; step_no: number }>`
      update pipeline_steps set
        status = 'running', started_at = coalesce(started_at, now())
      where id = ${stepId} and status in ('pending', 'running')
      returning run_id, step_no
    `.execute(trx);
    const row = step.rows[0];
    if (row !== undefined) {
      await sql`
        update pipeline_runs set current_step = ${row.step_no}
        where id = ${Number(row.run_id)} and status = 'running'
      `.execute(trx);
    }
  }

  async markStepCompleted(trx: Trx, stepId: number, output: unknown): Promise<boolean> {
    const result = await sql`
      update pipeline_steps set
        status = 'succeeded', output_ref = ${JSON.stringify(output ?? {})}::jsonb,
        error = '', finished_at = now()
      where id = ${stepId} and status in ('pending', 'running')
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async markStepFailed(trx: Trx, stepId: number, error: string, attemptNo?: number): Promise<boolean> {
    const attemptGuard = attemptNo ?? null;
    const result = await sql`
      update pipeline_steps set
        status = 'failed', error = ${error}, finished_at = now()
      where id = ${stepId} and status in ('pending', 'running')
        and (${attemptGuard}::int is null or attempt_count = ${attemptGuard})
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async markStepBlocked(trx: Trx, stepId: number, error: string): Promise<boolean> {
    const result = await sql`
      update pipeline_steps set
        status = 'blocked', error = ${error}, finished_at = now()
      where id = ${stepId} and status in ('pending', 'running')
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async finishRun(
    trx: Trx,
    runId: number,
    status: RunStatus,
    error: string,
  ): Promise<boolean> {
    const result = await sql`
      update pipeline_runs set
        status = ${status}, error = ${error}, finished_at = now()
      where id = ${runId} and status = 'running'
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async createAttempt(trx: Trx, input: { stepId: number; attemptNo: number }): Promise<void> {
    // Conflict-safe: a duplicate create for the same attempt refreshes the running
    // lease instead of duplicating or renumbering it. Redelivered requested events
    // go to the dispatcher, which does not call createAttempt.
    await sql`
      insert into pipeline_step_attempts (step_id, attempt_no, status, started_at, lease_expires_at)
      values (${input.stepId}, ${input.attemptNo}, 'running', now(), now() + ${ATTEMPT_LEASE_INTERVAL}::interval)
      on conflict (step_id, attempt_no) do update
        set lease_expires_at = excluded.lease_expires_at
        where pipeline_step_attempts.status = 'running'
    `.execute(trx);
    await sql`
      update pipeline_steps
      set lease_expires_at = now() + ${ATTEMPT_LEASE_INTERVAL}::interval
      where id = ${input.stepId}
    `.execute(trx);
  }

  async completeAttempt(
    trx: Trx,
    input: { stepId: number; attemptNo: number; status: "succeeded" | "failed"; error?: string },
  ): Promise<void> {
    const result = await sql`
      update pipeline_step_attempts set
        status = ${input.status}, error = ${input.error ?? ""}, finished_at = now()
      where step_id = ${input.stepId} and attempt_no = ${input.attemptNo} and status = 'running'
    `.execute(trx);
    if (Number(result.numAffectedRows ?? 0) > 0) {
      await sql`
        update pipeline_steps set lease_expires_at = null where id = ${input.stepId}
      `.execute(trx);
    }
  }

  async findAttempts(stepId: number): Promise<StepAttempt[]> {
    const result = await sql<AttemptRow>`
      select * from pipeline_step_attempts
      where step_id = ${stepId}
      order by attempt_no asc
    `.execute(this.db);
    return result.rows.map(attemptOf);
  }

  async incrementAttemptCount(trx: Trx, stepId: number): Promise<number> {
    const result = await sql<{ attempt_count: number }>`
      update pipeline_steps set attempt_count = attempt_count + 1
      where id = ${stepId}
      returning attempt_count
    `.execute(trx);
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(`pipeline step ${stepId} not found`);
    }
    return Number(row.attempt_count);
  }

  async resetStepForRetry(trx: Trx, stepId: number): Promise<boolean> {
    const result = await sql`
      update pipeline_steps set
        status = 'pending', error = '', finished_at = null, lease_expires_at = null
      where id = ${stepId} and status = 'failed'
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async findExpiredAttempts(
    now: Date,
    limit: number,
  ): Promise<Array<{ stepId: number; runId: number; attemptNo: number }>> {
    const result = await sql<{ step_id: string; run_id: string; attempt_no: number }>`
      select a.step_id, s.run_id, a.attempt_no
      from pipeline_step_attempts a
      join pipeline_steps s on s.id = a.step_id
      join pipeline_runs r on r.id = s.run_id
      where a.status = 'running' and a.lease_expires_at < ${now}
        and s.status = 'running' and r.status = 'running'
      order by a.id asc
      limit ${limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      stepId: Number(row.step_id),
      runId: Number(row.run_id),
      attemptNo: row.attempt_no,
    }));
  }

  async expireAttempt(
    trx: Trx,
    stepId: number,
    attemptNo: number,
    error?: string,
  ): Promise<boolean> {
    const result = await sql`
      update pipeline_step_attempts set
        status = 'timed_out', error = ${error ?? "lease_expired"}, finished_at = now()
      where step_id = ${stepId} and attempt_no = ${attemptNo} and status = 'running'
    `.execute(trx);
    const expired = Number(result.numAffectedRows ?? 0) > 0;
    if (expired) {
      // Mirror completeAttempt: a closed attempt must not leave a stale step lease.
      await sql`
        update pipeline_steps set lease_expires_at = null where id = ${stepId}
      `.execute(trx);
    }
    return expired;
  }

  async findRunByIdForUpdate(trx: Trx, runId: number): Promise<PipelineRun | undefined> {
    const result = await sql<RunRow>`
      select * from pipeline_runs where id = ${runId} for update
    `.execute(trx);
    return result.rows[0] === undefined ? undefined : runOf(result.rows[0]);
  }

  async resumeRunForRetry(trx: Trx, runId: number, stepNo: number): Promise<boolean> {
    const result = await sql`
      update pipeline_runs set
        status = 'running', error = '', finished_at = null, current_step = ${stepNo}
      where id = ${runId} and status = 'failed'
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0) > 0;
  }
}
