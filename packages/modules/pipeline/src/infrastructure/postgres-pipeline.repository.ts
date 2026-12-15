import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type {
  CreateRunInput,
  InsertProfileInput,
  PipelineRepository,
  Trx,
} from "../application/ports.js";
import type { ContentKind, ProcessingProfile, StageSpec } from "../domain/profile.js";
import type { PipelineRun, PipelineStep, RunStatus, StepStatus } from "../domain/run.js";

interface ProfileRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string | null;
  space_id: string;
  name: string;
  version: number;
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
  namespace_id: string | null;
  space_id: string;
  document_id: string;
  document_version_id: string;
  profile_id: string;
  profile_version: number;
  status: RunStatus;
  current_step: number;
  error: string;
  started_at: Date;
  finished_at: Date | null;
}

interface StepRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string | null;
  space_id: string;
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
}

const profileOf = (row: ProfileRow): ProcessingProfile => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id ?? row.space_id),
  spaceId: Number(row.space_id ?? row.namespace_id),
  name: row.name,
  version: row.version,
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
  namespaceId: Number(row.namespace_id ?? row.space_id),
  spaceId: Number(row.space_id ?? row.namespace_id),
  documentId: Number(row.document_id),
  documentVersionId: Number(row.document_version_id),
  profileId: Number(row.profile_id),
  profileVersion: row.profile_version,
  status: row.status,
  currentStep: row.current_step,
  error: row.error,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const stepOf = (row: StepRow): PipelineStep => ({
  id: Number(row.id),
  publicId: row.public_id,
  runId: Number(row.run_id),
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id ?? row.space_id),
  spaceId: Number(row.space_id ?? row.namespace_id),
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
        public_id, org_id, space_id, namespace_id, name, version, content_kind, stages,
        corpus_governance, is_default, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId}, ${input.name},
        ${input.version}, ${input.contentKind}, ${JSON.stringify(input.stages)}::jsonb,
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
      where coalesce(namespace_id, space_id) = ${namespaceId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : profileOf(result.rows[0]);
  }

  async findDefaultProfile(
    namespaceId: number,
    contentKind: ContentKind,
  ): Promise<ProcessingProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from processing_profiles
      where coalesce(namespace_id, space_id) = ${namespaceId}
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
      where coalesce(namespace_id, space_id) = ${namespaceId}
      order by name asc, version desc
    `.execute(this.db);
    return result.rows.map(profileOf);
  }

  async nextProfileVersion(trx: Trx, namespaceId: number, name: string): Promise<number> {
    const result = await sql<{ next: number }>`
      select coalesce(max(version), 0) + 1 as next
      from processing_profiles
      where coalesce(namespace_id, space_id) = ${namespaceId} and name = ${name}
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
      where coalesce(namespace_id, space_id) = ${namespaceId}
        and content_kind = ${contentKind} and is_default = true
    `.execute(trx);
    await sql`
      update processing_profiles set is_default = true
      where id = ${profileId} and coalesce(namespace_id, space_id) = ${namespaceId}
    `.execute(trx);
  }

  async createRun(trx: Trx, input: CreateRunInput): Promise<PipelineRun> {
    const inserted = await sql<RunRow>`
      insert into pipeline_runs (
        public_id, org_id, space_id, namespace_id, document_id, document_version_id,
        profile_id, profile_version
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.namespaceId},
        ${input.documentId},
        ${input.documentVersionId}, ${input.profileId}, ${input.profileVersion}
      )
      on conflict (document_version_id, profile_version) do nothing
      returning *
    `.execute(trx);
    if (inserted.rows[0] !== undefined) {
      return runOf(inserted.rows[0]);
    }
    const existing = await sql<RunRow>`
      select * from pipeline_runs
      where document_version_id = ${input.documentVersionId}
        and profile_version = ${input.profileVersion}
    `.execute(trx);
    return runOf(existing.rows[0]!);
  }

  async createSteps(trx: Trx, runId: number, stages: StageSpec[]): Promise<PipelineStep[]> {
    const runResult = await sql<{
      org_id: string;
      namespace_id: string | null;
      space_id: string;
    }>`
      select org_id, namespace_id, space_id from pipeline_runs where id = ${runId}
    `.execute(trx);
    const run = runResult.rows[0];
    if (run === undefined) {
      throw new Error(`pipeline run ${runId} not found`);
    }
    const namespaceId = Number(run.namespace_id ?? run.space_id);
    const spaceId = Number(run.space_id ?? run.namespace_id);
    const steps: PipelineStep[] = [];
    for (const [index, stage] of stages.entries()) {
      const { plugin, pluginVersion } = splitPlugin(stage.plugin);
      const inserted = await sql<StepRow>`
        insert into pipeline_steps (
          public_id, org_id, space_id, namespace_id, run_id, step_no, kind, plugin,
          plugin_version, config, config_hash, input_ref
        ) values (
          ${createId()}, ${Number(run.org_id)}, ${spaceId}, ${namespaceId}, ${runId},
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
      where coalesce(namespace_id, space_id) = ${namespaceId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : runOf(result.rows[0]);
  }

  async findRunByVersion(
    versionId: number,
    profileVersion: number,
  ): Promise<PipelineRun | undefined> {
    const result = await sql<RunRow>`
      select * from pipeline_runs
      where document_version_id = ${versionId} and profile_version = ${profileVersion}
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

  async markStepFailed(trx: Trx, stepId: number, error: string): Promise<boolean> {
    const result = await sql`
      update pipeline_steps set
        status = 'failed', error = ${error}, finished_at = now()
      where id = ${stepId} and status in ('pending', 'running')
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
}
