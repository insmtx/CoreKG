import { createHash } from "node:crypto";
import { sql } from "kysely";
import { createId, type Db } from "@corekg/framework";
import type { ContentKind, ProcessingProfile, StageSpec } from "../domain/profile.js";
import type { PipelineRun, PipelineStep, RunStatus } from "../domain/run.js";
import type { CreateRunInput, InsertProfileInput, PipelineRepository, Trx } from "../application/ports.js";

interface ProfileRow {
  id: string;
  public_id: string;
  org_id: string;
  space_id: string;
  name: string;
  version: number;
  content_kind: ContentKind;
  stages: StageSpec[];
  is_default: boolean;
}

interface RunRow {
  id: string;
  public_id: string;
  org_id: string;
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
  step_no: number;
  kind: PipelineStep["kind"];
  plugin: string;
  plugin_version: string;
  config: unknown;
  status: PipelineStep["status"];
}

const profileOf = (row: ProfileRow): ProcessingProfile => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  spaceId: Number(row.space_id),
  name: row.name,
  version: row.version,
  contentKind: row.content_kind,
  stages: row.stages,
  isDefault: row.is_default,
});

const runOf = (row: RunRow): PipelineRun => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  spaceId: Number(row.space_id),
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
  stepNo: row.step_no,
  kind: row.kind,
  plugin: row.plugin,
  pluginVersion: row.plugin_version,
  config: row.config,
  status: row.status,
});

/** `name@version` -> name + version; a bare name has an empty version. */
const splitPlugin = (plugin: string): { name: string; version: string } => {
  const at = plugin.lastIndexOf("@");
  return at === -1
    ? { name: plugin, version: "" }
    : { name: plugin.slice(0, at), version: plugin.slice(at + 1) };
};

/** Stable snapshot hash so replay can prove a step ran the stored config. */
const hashConfig = (config: unknown): string =>
  createHash("sha256").update(JSON.stringify(config ?? {})).digest("hex");

export class PostgresPipelineRepository implements PipelineRepository {
  constructor(private readonly db: Db) {}

  async insertProfile(trx: Trx, input: InsertProfileInput): Promise<ProcessingProfile> {
    const result = await sql<ProfileRow>`
      insert into processing_profiles (
        public_id, org_id, space_id, name, version, content_kind, stages, is_default, created_by
      ) values (
        ${createId()}, ${input.orgId}, ${input.spaceId}, ${input.name}, ${input.version},
        ${input.contentKind}, ${JSON.stringify(input.stages)}::jsonb, ${input.isDefault},
        ${input.createdBy ?? 0}
      ) returning *
    `.execute(trx);
    return profileOf(result.rows[0]!);
  }

  async findProfileByPublicId(
    spaceId: number,
    publicId: string,
  ): Promise<ProcessingProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from processing_profiles
      where space_id = ${spaceId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : profileOf(result.rows[0]);
  }

  async findDefaultProfile(
    spaceId: number,
    contentKind: ContentKind,
  ): Promise<ProcessingProfile | undefined> {
    const result = await sql<ProfileRow>`
      select * from processing_profiles
      where space_id = ${spaceId} and content_kind = ${contentKind}
        and is_default and status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : profileOf(result.rows[0]);
  }

  async listProfiles(spaceId: number): Promise<ProcessingProfile[]> {
    const result = await sql<ProfileRow>`
      select * from processing_profiles where space_id = ${spaceId} order by id desc
    `.execute(this.db);
    return result.rows.map(profileOf);
  }

  async nextProfileVersion(trx: Trx, spaceId: number, name: string): Promise<number> {
    const result = await sql<{ version: number }>`
      select coalesce(max(version), 0) + 1 as version from processing_profiles
      where space_id = ${spaceId} and name = ${name}
    `.execute(trx);
    return result.rows[0]!.version;
  }

  async setDefault(
    trx: Trx,
    spaceId: number,
    contentKind: ContentKind,
    profileId: number,
  ): Promise<void> {
    // Guard before clearing: the clear runs first, so a non-matching target
    // would otherwise remove the current default and set nothing.
    const target = await sql<{ status: string }>`
      select status from processing_profiles
      where id = ${profileId} and space_id = ${spaceId} and content_kind = ${contentKind}
    `.execute(trx);
    if (target.rows[0]?.status !== "active") {
      throw new Error(
        `setDefault: profile ${profileId} is not an active profile of this space/content kind`,
      );
    }
    await sql`
      update processing_profiles set is_default = false
      where space_id = ${spaceId} and content_kind = ${contentKind} and is_default
    `.execute(trx);
    await sql`
      update processing_profiles set is_default = true
      where id = ${profileId} and space_id = ${spaceId} and content_kind = ${contentKind}
    `.execute(trx);
  }

  async createRun(trx: Trx, input: CreateRunInput): Promise<PipelineRun> {
    const result = await sql<RunRow>`
      insert into pipeline_runs (
        public_id, org_id, space_id, document_id, document_version_id, profile_id, profile_version
      ) values (
        ${createId()}, ${input.orgId}, ${input.spaceId}, ${input.documentId},
        ${input.documentVersionId}, ${input.profileId}, ${input.profileVersion}
      ) returning *
    `.execute(trx);
    return runOf(result.rows[0]!);
  }

  async createSteps(trx: Trx, runId: number, stages: StageSpec[]): Promise<PipelineStep[]> {
    const run = await sql<{ org_id: string; space_id: string }>`
      select org_id, space_id from pipeline_runs where id = ${runId}
    `.execute(trx);
    const { org_id, space_id } = run.rows[0]!;
    const steps: PipelineStep[] = [];
    for (const [index, stage] of stages.entries()) {
      const { name, version } = splitPlugin(stage.plugin);
      const config = stage.config ?? {};
      const result = await sql<StepRow>`
        insert into pipeline_steps (
          public_id, org_id, space_id, run_id, step_no, kind, plugin, plugin_version, config, config_hash
        ) values (
          ${createId()}, ${org_id}, ${space_id}, ${runId}, ${index + 1}, ${stage.kind},
          ${name}, ${version}, ${JSON.stringify(config)}::jsonb, ${hashConfig(config)}
        ) returning *
      `.execute(trx);
      steps.push(stepOf(result.rows[0]!));
    }
    return steps.sort((a, b) => a.stepNo - b.stepNo);
  }

  async findRunByPublicId(spaceId: number, publicId: string): Promise<PipelineRun | undefined> {
    const result = await sql<RunRow>`
      select * from pipeline_runs where space_id = ${spaceId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : runOf(result.rows[0]);
  }

  async findRunById(id: number): Promise<PipelineRun | undefined> {
    const result = await sql<RunRow>`
      select * from pipeline_runs where id = ${id}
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

  async findSteps(runId: number): Promise<PipelineStep[]> {
    const result = await sql<StepRow>`
      select * from pipeline_steps where run_id = ${runId} order by step_no asc
    `.execute(this.db);
    return result.rows.map(stepOf);
  }

  async markStepRunning(trx: Trx, stepId: number): Promise<void> {
    await sql`
      update pipeline_steps set status = 'running', started_at = now()
      where id = ${stepId}
    `.execute(trx);
  }

  async markStepCompleted(trx: Trx, stepId: number, output: unknown): Promise<void> {
    await sql`
      update pipeline_steps
      set status = 'succeeded', output_ref = ${JSON.stringify(output ?? {})}::jsonb, finished_at = now()
      where id = ${stepId}
    `.execute(trx);
  }

  async markStepFailed(trx: Trx, stepId: number, error: string): Promise<void> {
    await sql`
      update pipeline_steps set status = 'failed', error = ${error}, finished_at = now()
      where id = ${stepId}
    `.execute(trx);
  }

  async markStepBlocked(trx: Trx, stepId: number, error: string): Promise<void> {
    await sql`
      update pipeline_steps set status = 'blocked', error = ${error}, finished_at = now()
      where id = ${stepId}
    `.execute(trx);
  }

  async finishRun(trx: Trx, runId: number, status: RunStatus, error: string): Promise<void> {
    await sql`
      update pipeline_runs set status = ${status}, error = ${error}, finished_at = now()
      where id = ${runId}
    `.execute(trx);
  }
}
