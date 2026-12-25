import { createHash } from "node:crypto";
import type { EventEnvelope, EventType } from "@corekg/contracts";
import {
  createId,
  getRequestContext,
  withTransaction,
  type ArtifactContract,
  type Db,
  type OutboxWriter,
  type PluginCatalog,
} from "@corekg/framework";
import { compilePlan } from "../domain/plan.js";
import { validateProfileStages, type ContentKind, type ProcessingProfile, type StageSpec } from "../domain/profile.js";
import { advanceAfterComplete, type PipelineRun, type PipelineStep, type RunStatus } from "../domain/run.js";
import {
  identityStageConfigResolver,
  type DocumentVersionPort,
  type PipelineRepository,
  type PipelineStartInput,
  type StageConfigResolver,
} from "./ports.js";

export interface PipelineOrchestratorDeps {
  db: Db;
  repository: PipelineRepository;
  outbox: OutboxWriter;
  catalog: PluginCatalog;
  documentVersions: DocumentVersionPort;
  stageConfigResolver?: StageConfigResolver;
  now?: () => Date;
}

interface PlanSnapshot {
  profile: {
    id: number;
    public_id: string;
    name: string;
    version: number;
    purpose: ProcessingProfile["purpose"];
    content_kind: ContentKind;
  };
  stages: Array<{
    step_no: number;
    kind: PipelineStep["kind"];
    plugin: string;
    config: Record<string, unknown>;
    config_hash: string;
    contract: { inputs: ArtifactContract[]; outputs: ArtifactContract[] };
  }>;
}

const sha256 = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value ?? {})).digest("hex");

function splitPlugin(value: string): { plugin: string; pluginVersion: string } {
  const at = value.lastIndexOf("@");
  if (at <= 0) {
    throw new Error(`profile_invalid: plugin must be name@version: ${value}`);
  }
  return { plugin: value.slice(0, at), pluginVersion: value.slice(at + 1) };
}

export function builtInDefaultStages(contentKind: ContentKind): StageSpec[] {
  if (contentKind === "excel") {
    return [
      { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["excel"] } },
      { kind: "publisher", plugin: "excel.publish@1.0.0", config: {} },
    ];
  }
  return [
    { kind: "parser", plugin: "parser-router@1.0.0", config: { chain: ["mineru", "plaintext", "docx", "pptx", "html"] } },
    { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "v2" } },
    { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
  ];
}

export class PipelineOrchestrator {
  private readonly now: () => Date;
  private readonly resolver: StageConfigResolver;

  constructor(private readonly deps: PipelineOrchestratorDeps) {
    this.now = deps.now ?? (() => new Date());
    this.resolver = deps.stageConfigResolver ?? identityStageConfigResolver;
  }

  /** Lazily creates the built-in default profile and starts one idempotent run per version+key. */
  async start(input: PipelineStartInput): Promise<PipelineRun> {
    const idempotencyKey =
      input.idempotencyKey ?? (input.origin === "initial" ? "initial" : createId());
    const profile = await this.resolveProfile(input);
    const { stages: resolvedStages, snapshot: planSnapshot } = await this.resolveStages(
      profile,
      input.versionId,
    );
    const runPublicId = createId();
    return withTransaction(this.deps.db, async (trx) => {
      const locked = await this.deps.repository.lockVersionForStart(trx, input.versionId);
      if (locked === undefined) {
        throw new Error(`document version ${input.versionId} not found`);
      }
      const existing = await this.deps.repository.findRunByIdempotencyKey(
        input.versionId,
        idempotencyKey,
      );
      if (existing !== undefined) {
        return existing;
      }
      const fenceToken = await this.deps.repository.bumpGeneration(trx, input.versionId);
      await this.deps.repository.cancelRunningRuns(
        trx,
        input.versionId,
        `superseded_by:${runPublicId}`,
      );
      const created = await this.deps.repository.createRun(trx, {
        publicId: runPublicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        documentId: input.documentId,
        documentVersionId: input.versionId,
        profileId: profile.id,
        profileVersion: profile.version,
        origin: input.origin,
        idempotencyKey,
        fenceToken,
        planSnapshot,
      });
      if (created.publicId !== runPublicId) {
        return created;
      }
      if (input.origin === "reparse") {
        await this.deps.documentVersions.resetForReparse(trx, input.versionId);
      }
      const steps = await this.deps.repository.createSteps(trx, created.id, resolvedStages);
      const first = steps[0];
      if (first === undefined) {
        throw new Error("profile_invalid: stages are empty");
      }
      await this.deps.documentVersions.setProfileVersion(trx, input.versionId, profile.version);
      await this.deps.repository.markStepRunning(trx, first.id);
      await this.appendEvent(trx, "pipeline.run.started", "pipeline_run", created.id, profile.version, {
        run_id: String(created.id),
        document_version_id: String(input.versionId),
        profile_id: String(profile.id),
        profile_version: profile.version,
      }, created.orgId, created.namespaceId);
      await this.appendStepRequested(trx, created, first);
      return created;
    });
  }

  async handleCompleted(input: {
    run_id: string;
    step_id: string;
    step_no?: number;
    outputs?: unknown;
  }): Promise<void> {
    const runId = Number(input.run_id);
    const stepId = Number(input.step_id);
    if (!Number.isSafeInteger(runId) || !Number.isSafeInteger(stepId)) {
      return;
    }
    await withTransaction(this.deps.db, async (trx) => {
      const run = await this.deps.repository.findRunById(runId);
      if (run === undefined || run.status !== "running") {
        return;
      }
      const before = await this.deps.repository.findSteps(run.id);
      const target = before.find((step) => step.id === stepId);
      if (target === undefined || target.status !== "running") {
        return;
      }
      const updated = await this.deps.repository.markStepCompleted(trx, stepId, input.outputs ?? {});
      if (!updated) {
        return;
      }
      const steps = await this.deps.repository.findSteps(run.id);
      const current = steps.find((step) => step.id === stepId);
      const nextNo =
        current === undefined ? undefined : advanceAfterComplete(steps, current.stepNo).next;
      if (nextNo === undefined) {
        const finished = await this.deps.repository.finishRun(trx, run.id, "succeeded", "");
        if (!finished) {
          return;
        }
        const total = steps.length;
        await this.appendEvent(trx, "pipeline.run.completed", "pipeline_run", run.id, total + 1, {
          run_id: String(run.id),
          document_version_id: String(run.documentVersionId),
        }, run.orgId, run.namespaceId);
        return;
      }
      const next = steps.find((step) => step.stepNo === nextNo);
      if (next === undefined) {
        return;
      }
      await this.deps.repository.markStepRunning(trx, next.id);
      await this.appendStepRequested(trx, run, next);
    });
  }

  async handleFailed(input: {
    run_id: string;
    step_id: string;
    step_no?: number;
    error: string;
  }): Promise<void> {
    const runId = Number(input.run_id);
    const stepId = Number(input.step_id);
    if (!Number.isSafeInteger(runId) || !Number.isSafeInteger(stepId)) {
      return;
    }
    await withTransaction(this.deps.db, async (trx) => {
      const run = await this.deps.repository.findRunById(runId);
      if (run === undefined || run.status !== "running") {
        return;
      }
      const before = await this.deps.repository.findSteps(run.id);
      const target = before.find((step) => step.id === stepId);
      if (target === undefined) {
        return;
      }
      if (target.status !== "failed") {
        if (target.status !== "running") {
          return;
        }
        const updated = await this.deps.repository.markStepFailed(trx, stepId, input.error);
        if (!updated) {
          return;
        }
      }
      const finished = await this.deps.repository.finishRun(trx, run.id, "failed", input.error);
      if (!finished) {
        return;
      }
      await this.appendEvent(trx, "pipeline.run.failed", "pipeline_run", run.id, run.profileVersion + 1, {
        run_id: String(run.id),
        error: input.error,
      }, run.orgId, run.namespaceId);
    });
  }

  private async resolveProfile(input: PipelineStartInput): Promise<ProcessingProfile> {
    const existing = await this.deps.repository.findDefaultProfile(input.namespaceId, input.contentKind);
    if (existing !== undefined) {
      return existing;
    }
    const stages = builtInDefaultStages(input.contentKind);
    validateProfileStages(
      { purpose: "document_ingestion", contentKind: input.contentKind, stages },
      this.deps.catalog,
    );
    try {
      return await withTransaction(this.deps.db, (trx) =>
        this.deps.repository.insertProfile(trx, {
          publicId: createId(),
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          name: "default",
          version: 1,
          purpose: "document_ingestion",
          contentKind: input.contentKind,
          stages,
          isDefault: true,
          createdBy: 0,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await this.deps.repository.findDefaultProfile(input.namespaceId, input.contentKind);
        if (raced !== undefined) {
          return raced;
        }
      }
      throw error;
    }
  }

  private async resolveStages(
    profile: ProcessingProfile,
    versionId: number,
  ): Promise<{ stages: StageSpec[]; snapshot: PlanSnapshot }> {
    const plan = compilePlan(profile);
    const stages: StageSpec[] = [];
    const snapshotStages: PlanSnapshot["stages"] = [];
    for (const stage of plan.stages) {
      const { plugin, pluginVersion } = splitPlugin(stage.plugin);
      const manifest = this.deps.catalog.get(`${plugin}@${pluginVersion}`);
      if (manifest === undefined) {
        throw new Error(`profile_invalid: unknown plugin ${stage.plugin}`);
      }
      const config = await this.resolver.resolve({
        profile,
        stage,
        catalog: this.deps.catalog,
      });
      const parsed = manifest.configSchema.safeParse(config);
      if (!parsed.success) {
        throw new Error(`profile_invalid: invalid config for ${stage.plugin}: ${parsed.error.message}`);
      }
      const resolvedConfig = (parsed.data ?? {}) as Record<string, unknown>;
      const configHash = sha256(resolvedConfig);
      stages.push({
        kind: stage.kind,
        plugin: `${plugin}@${pluginVersion}`,
        config: resolvedConfig,
        configHash,
        inputRef: { document_version_id: String(versionId) },
      });
      snapshotStages.push({
        step_no: stages.length,
        kind: stage.kind,
        plugin: stage.plugin,
        config: resolvedConfig,
        config_hash: configHash,
        contract: { inputs: manifest.inputs, outputs: manifest.outputs },
      });
    }
    return {
      stages,
      snapshot: {
        profile: {
          id: profile.id,
          public_id: profile.publicId,
          name: profile.name,
          version: profile.version,
          purpose: profile.purpose,
          content_kind: profile.contentKind,
        },
        stages: snapshotStages,
      },
    };
  }

  private async appendStepRequested(
    trx: Parameters<Parameters<typeof withTransaction>[1]>[0],
    run: PipelineRun,
    step: PipelineStep,
  ): Promise<void> {
    await this.appendEvent(trx, "pipeline.step.requested", "pipeline_step", step.id, 1, {
      run_id: String(run.id),
      step_id: String(step.id),
      step_no: step.stepNo,
      kind: step.kind,
      plugin: step.plugin,
      plugin_version: step.pluginVersion,
      config: step.config ?? {},
      inputs: step.input ?? {},
    }, run.orgId, run.namespaceId);
  }

  private async appendEvent(
    trx: Parameters<Parameters<typeof withTransaction>[1]>[0],
    eventType: EventType,
    aggregateType: string,
    aggregateId: number,
    aggregateVersion: number,
    payload: Record<string, unknown>,
    orgId: number,
    namespaceId: number,
  ): Promise<void> {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: aggregateType,
      aggregate_id: String(aggregateId),
      aggregate_version: aggregateVersion,
      org_id: String(orgId),
      namespace_id: String(namespaceId),
      occurred_at: this.now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload,
    };
    await this.deps.outbox.append(trx, event);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

export type { RunStatus };
