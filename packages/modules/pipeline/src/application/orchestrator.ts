import { createHash } from "node:crypto";
import {
  ARTIFACTS,
  artifactContractSchema,
  type EventEnvelope,
  type EventType,
} from "@corekg/contracts";
import {
  AppError,
  ExternalOperationService,
  createId,
  getRequestContext,
  withTransaction,
  type ArtifactContract,
  type Db,
  type OutboxWriter,
  type PluginCatalog,
  type StepArtifact,
} from "@corekg/framework";
import { z } from "zod";
import {
  artifactContractViolation,
  artifactMapOf,
  isStepArtifact,
  resolveStepInputs,
  validateStepOutputs,
} from "../domain/artifacts.js";
import { compilePlan } from "../domain/plan.js";
import { validateProfileStages, type ContentKind, type ProcessingProfile, type StageSpec } from "../domain/profile.js";
import { advanceAfterComplete, type PipelineRun, type PipelineStep, type RunStatus } from "../domain/run.js";
import {
  identityStageConfigResolver,
  type DocumentVersionPort,
  type ExternalOperationDirectory,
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
  externalOperations?: ExternalOperationDirectory;
  now?: () => Date;
}

interface StageContract {
  inputs: ArtifactContract[];
  outputs: ArtifactContract[];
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
    contract: StageContract;
  }>;
}

/** Tolerates extra snapshot fields; contracts must stay camelCase and complete. */
const planSnapshotSchema = z.looseObject({
  profile: z
    .looseObject({ content_kind: z.enum(["text", "excel"]).optional() })
    .optional(),
  stages: z.array(
    z.looseObject({
      step_no: z.number().int().positive(),
      plugin: z.string().min(1),
      contract: z.object({
        inputs: z.array(artifactContractSchema),
        outputs: z.array(artifactContractSchema),
      }),
    }),
  ),
});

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
    { kind: "index", plugin: "passage.index@1.0.0", config: { chunkerVersion: "v3" } },
    { kind: "publisher", plugin: "passage.publish@1.0.0", config: {} },
  ];
}

/** Run-initial context artifact (design §5.2); persisted with step_id NULL. */
function documentVersionArtifact(
  versionId: number,
  documentId: number,
  contentKind: ContentKind,
  actorId?: number,
): StepArtifact {
  return {
    key: ARTIFACTS.documentVersion.key,
    type: ARTIFACTS.documentVersion.type,
    schema_version: ARTIFACTS.documentVersion.schemaVersion,
    cardinality: ARTIFACTS.documentVersion.cardinality,
    value: {
      document_version_id: String(versionId),
      document_id: String(documentId),
      content_kind: contentKind,
      actor_id: actorId ?? 0,
    },
  };
}

/** Monotonic run version: grows with every attempt, so retries never regress it. */
function runAggregateVersion(steps: PipelineStep[]): number {
  return 1 + steps.reduce((sum, step) => sum + (step.attemptCount ?? 0), 0);
}

function initialArtifactOf(run: PipelineRun): StepArtifact {
  const parsed = planSnapshotSchema.safeParse(run.planSnapshot);
  const contentKind =
    parsed.success && parsed.data.profile?.content_kind !== undefined
      ? parsed.data.profile.content_kind
      : "text";
  return documentVersionArtifact(run.documentVersionId, run.documentId, contentKind);
}

function stageContractOf(planSnapshot: unknown, step: PipelineStep): StageContract {
  const parsed = planSnapshotSchema.safeParse(planSnapshot);
  if (!parsed.success) {
    throw artifactContractViolation(`plan snapshot invalid for step ${step.id}`);
  }
  const stage =
    parsed.data.stages.find((item) => item.step_no === step.stepNo) ??
    parsed.data.stages.find(
      (item) => item.plugin === `${step.plugin}@${step.pluginVersion}`,
    );
  if (stage === undefined) {
    throw artifactContractViolation(`plan snapshot missing contract for step ${step.id}`);
  }
  return stage.contract;
}

function parseArtifacts(value: unknown): StepArtifact[] {
  if (!Array.isArray(value)) {
    throw artifactContractViolation("artifacts must be an array");
  }
  const artifacts: StepArtifact[] = [];
  for (const item of value) {
    if (!isStepArtifact(item)) {
      throw artifactContractViolation(`invalid artifact structure: ${JSON.stringify(item)}`);
    }
    artifacts.push(item);
  }
  return artifacts;
}

export class PipelineOrchestrator {
  private readonly now: () => Date;
  private readonly resolver: StageConfigResolver;
  private readonly externalOperations: ExternalOperationDirectory;

  constructor(private readonly deps: PipelineOrchestratorDeps) {
    this.now = deps.now ?? (() => new Date());
    this.resolver = deps.stageConfigResolver ?? identityStageConfigResolver;
    this.externalOperations =
      deps.externalOperations ?? new ExternalOperationService({ db: deps.db });
  }

  /** Lazily creates the built-in default profile and starts one idempotent run per version+key. */
  async start(input: PipelineStartInput): Promise<PipelineRun> {
    const idempotencyKey =
      input.idempotencyKey ?? (input.origin === "initial" ? "initial" : createId());
    const profile = await this.resolveProfile(input);
    const { stages: resolvedStages, snapshot: planSnapshot } = await this.resolveStages(
      profile,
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
      const initialArtifact = documentVersionArtifact(
        input.versionId,
        input.documentId,
        input.contentKind,
        input.actorId,
      );
      const initialInputs = { [initialArtifact.key]: initialArtifact };
      await this.deps.repository.insertArtifacts(trx, created.id, null, [initialArtifact]);
      await this.deps.repository.updateStepInput(trx, first.id, initialInputs);
      await this.deps.documentVersions.setProfileVersion(trx, input.versionId, profile.version);
      await this.appendEvent(trx, "pipeline.run.started", "pipeline_run", created.id, runAggregateVersion(steps), {
        run_id: String(created.id),
        document_version_id: String(input.versionId),
        profile_id: String(profile.id),
        profile_version: profile.version,
      }, created.orgId, created.namespaceId);
      await this.beginAttempt(trx, created, first, initialInputs);
      return created;
    });
  }

  async handleCompleted(input: {
    run_id: string;
    step_id: string;
    step_no?: number | undefined;
    attempt_no?: number | undefined;
    artifacts?: unknown;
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
      if (input.step_no !== undefined && input.step_no !== target.stepNo) {
        return;
      }
      // Only the step's current attempt may complete it; stale leases are ignored.
      const currentAttempt = target.attemptCount ?? 0;
      if (currentAttempt <= 0) {
        return;
      }
      if (input.attempt_no !== undefined && input.attempt_no !== currentAttempt) {
        return;
      }
      const rawArtifacts = Array.isArray(input.artifacts) ? input.artifacts : [];
      const failTarget = async (error: string): Promise<void> => {
        await this.deps.repository.completeAttempt(trx, {
          stepId,
          attemptNo: currentAttempt,
          status: "failed",
          error,
        });
        await this.deps.repository.markStepFailed(trx, stepId, error);
        const finished = await this.deps.repository.finishRun(trx, run.id, "failed", error);
        if (!finished) {
          return;
        }
        await this.appendStepFailed(
          trx,
          run,
          target,
          error,
          currentAttempt,
          rawArtifacts.filter(isStepArtifact),
        );
        await this.appendRunFailed(trx, run, error, before);
      };
      let artifacts: StepArtifact[];
      let contract: StageContract;
      try {
        artifacts = parseArtifacts(input.artifacts);
        contract = stageContractOf(run.planSnapshot, target);
        validateStepOutputs(contract.outputs, artifacts);
        const persisted = await this.deps.repository.findArtifacts(run.id, trx);
        const persistedKeys = new Set(persisted.map((artifact) => artifact.key));
        for (const artifact of artifacts) {
          if (persistedKeys.has(artifact.key)) {
            throw artifactContractViolation(`artifact key already produced: ${artifact.key}`);
          }
        }
      } catch (error) {
        await failTarget(error instanceof Error ? error.message : String(error));
        return;
      }
      // The guarded step update serializes concurrent duplicate completions:
      // the loser sees a non-running step and returns before writing artifacts.
      // Both writes stay in this transaction, so completion remains atomic.
      const updated = await this.deps.repository.markStepCompleted(
        trx,
        stepId,
        artifactMapOf(artifacts),
      );
      if (!updated) {
        return;
      }
      await this.deps.repository.insertArtifacts(trx, run.id, stepId, artifacts);
      await this.deps.repository.completeAttempt(trx, {
        stepId,
        attemptNo: currentAttempt,
        status: "succeeded",
      });
      const steps = await this.deps.repository.findSteps(run.id);
      const current = steps.find((step) => step.id === stepId);
      const nextNo =
        current === undefined ? undefined : advanceAfterComplete(steps, current.stepNo).next;
      if (nextNo === undefined) {
        const finished = await this.deps.repository.finishRun(trx, run.id, "succeeded", "");
        if (!finished) {
          return;
        }
        await this.appendEvent(trx, "pipeline.run.completed", "pipeline_run", run.id, runAggregateVersion(steps), {
          run_id: String(run.id),
          document_version_id: String(run.documentVersionId),
        }, run.orgId, run.namespaceId);
        return;
      }
      const next = steps.find((step) => step.stepNo === nextNo);
      if (next === undefined) {
        return;
      }
      const ledger = await this.deps.repository.findArtifacts(run.id, trx);
      // Prefer the persisted run-initial artifact so actor attribution survives retries.
      const persistedInitial = ledger.find(
        (artifact) => artifact.key === ARTIFACTS.documentVersion.key,
      );
      const contextArtifacts = {
        [ARTIFACTS.documentVersion.key]: persistedInitial ?? initialArtifactOf(run),
      };
      const producedArtifacts = artifactMapOf(
        ledger.filter((artifact) => artifact.key !== ARTIFACTS.documentVersion.key),
      );
      let inputs: Record<string, StepArtifact>;
      try {
        const nextContract = stageContractOf(run.planSnapshot, next);
        inputs = resolveStepInputs(nextContract.inputs, contextArtifacts, producedArtifacts);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.deps.repository.markStepFailed(trx, next.id, message);
        const finished = await this.deps.repository.finishRun(trx, run.id, "failed", message);
        if (!finished) {
          return;
        }
        // The next step never started an attempt; the event schema still needs a positive number.
        await this.appendStepFailed(trx, run, next, message, 1, []);
        await this.appendRunFailed(trx, run, message, steps);
        return;
      }
      await this.deps.repository.updateStepInput(trx, next.id, inputs);
      await this.beginAttempt(trx, run, next, inputs);
    });
  }

  async handleFailed(input: {
    run_id: string;
    step_id: string;
    step_no?: number | undefined;
    attempt_no?: number | undefined;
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
      if (input.step_no !== undefined && input.step_no !== target.stepNo) {
        return;
      }
      const currentAttempt = target.attemptCount ?? 0;
      if (currentAttempt <= 0) {
        return;
      }
      if (input.attempt_no !== undefined && input.attempt_no !== currentAttempt) {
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
      // Also closes attempts left running when the dispatcher already failed the step.
      await this.deps.repository.completeAttempt(trx, {
        stepId,
        attemptNo: currentAttempt,
        status: "failed",
        error: input.error,
      });
      const finished = await this.deps.repository.finishRun(trx, run.id, "failed", input.error);
      if (!finished) {
        return;
      }
      await this.appendRunFailed(trx, run, input.error, before);
    });
  }

  /** Retries the failed step inside the same run with a new attempt (design §6.4). */
  async retryStep(runPublicId: string, namespaceId: number): Promise<PipelineRun> {
    const run = await this.deps.repository.findRunByPublicId(namespaceId, runPublicId);
    if (run === undefined) {
      throw new AppError("run_not_found", 404, "run_not_found");
    }
    if (run.status !== "failed") {
      throw new AppError("run_not_retryable", 409, "run_not_retryable");
    }
    return withTransaction(this.deps.db, async (trx) => {
      const locked = await this.deps.repository.findRunByIdForUpdate(trx, run.id);
      if (locked === undefined || locked.status !== "failed") {
        throw new AppError("run_not_retryable", 409, "run_not_retryable");
      }
      const unknown = await this.externalOperations.listUnknown({
        orgId: locked.orgId,
        namespaceId,
        pipelineRunId: locked.id,
        limit: 1,
      });
      if (unknown.length > 0) {
        throw new AppError(
          "external_operation_unresolved",
          409,
          "external_operation_unresolved",
        );
      }
      const steps = await this.deps.repository.findSteps(run.id);
      // The earliest failed step blocks everything after it; only one should exist.
      const failed = steps
        .filter((step) => step.status === "failed")
        .sort((left, right) => left.stepNo - right.stepNo)[0];
      if (failed === undefined) {
        throw new AppError("run_not_retryable", 409, "run_not_retryable");
      }
      const inputs: Record<string, StepArtifact> = {};
      if (typeof failed.input === "object" && failed.input !== null) {
        for (const value of Object.values(failed.input as Record<string, unknown>)) {
          if (isStepArtifact(value)) {
            inputs[value.key] = value;
          }
        }
      }
      if (Object.keys(inputs).length === 0) {
        throw new AppError("run_not_retryable", 409, "run_not_retryable");
      }
      const reset = await this.deps.repository.resetStepForRetry(trx, failed.id);
      if (!reset) {
        throw new AppError("run_not_retryable", 409, "run_not_retryable");
      }
      const resumed = await this.deps.repository.resumeRunForRetry(trx, run.id, failed.stepNo);
      if (!resumed) {
        throw new AppError("run_not_retryable", 409, "run_not_retryable");
      }
      await this.beginAttempt(trx, locked, failed, inputs);
      return { ...locked, status: "running", error: "", finishedAt: null, currentStep: failed.stepNo };
    });
  }

  /**
   * Reaps attempts whose worker lease expired: marks them timed_out and fails
   * step/run with `lease_expired`. Operators retry via retryStep; no auto-retry.
   */
  async recoverExpiredAttempts(now?: Date, limit = 100): Promise<number> {
    const expired = await this.deps.repository.findExpiredAttempts(now ?? this.now(), limit);
    let recovered = 0;
    for (const item of expired) {
      const done = await withTransaction(this.deps.db, async (trx) => {
        const run = await this.deps.repository.findRunById(item.runId);
        if (run === undefined || run.status !== "running") {
          return false;
        }
        const steps = await this.deps.repository.findSteps(run.id);
        const step = steps.find((candidate) => candidate.id === item.stepId);
        if (step === undefined || step.status !== "running") {
          return false;
        }
        const unknown = await this.externalOperations.listUnknown({
          orgId: run.orgId,
          namespaceId: run.namespaceId,
          pipelineRunId: run.id,
          limit: 1,
        });
        const reason =
          unknown.length > 0 ? "external_operation_unresolved" : "lease_expired";
        const timedOut = await this.deps.repository.expireAttempt(
          trx,
          item.stepId,
          item.attemptNo,
          reason,
        );
        if (!timedOut) {
          return false;
        }
        await this.deps.repository.markStepFailed(trx, item.stepId, reason);
        const finished = await this.deps.repository.finishRun(trx, run.id, "failed", reason);
        if (!finished) {
          return false;
        }
        await this.appendStepFailed(trx, run, step, reason, item.attemptNo, []);
        await this.appendRunFailed(trx, run, reason, steps);
        return true;
      });
      if (done) {
        recovered += 1;
      }
    }
    return recovered;
  }

  /** Marks the step running, opens the next attempt lease and requests execution. */
  private async beginAttempt(
    trx: Parameters<Parameters<typeof withTransaction>[1]>[0],
    run: PipelineRun,
    step: PipelineStep,
    inputs: Record<string, StepArtifact>,
  ): Promise<void> {
    await this.deps.repository.markStepRunning(trx, step.id);
    const attemptNo = await this.deps.repository.incrementAttemptCount(trx, step.id);
    await this.deps.repository.createAttempt(trx, { stepId: step.id, attemptNo });
    await this.appendStepRequested(trx, run, step, inputs, attemptNo);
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
      });
      snapshotStages.push({
        step_no: stages.length,
        kind: stage.kind,
        plugin: stage.plugin,
        config: resolvedConfig,
        config_hash: configHash,
        contract: {
          inputs: manifest.inputs.map((contract) => ({ ...contract })),
          outputs: manifest.outputs.map((contract) => ({ ...contract })),
        },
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
    inputs: Record<string, StepArtifact>,
    attemptNo: number,
  ): Promise<void> {
    await this.appendEvent(trx, "pipeline.step.requested", "pipeline_step", step.id, 1, {
      run_id: String(run.id),
      step_id: String(step.id),
      step_no: step.stepNo,
      attempt_no: attemptNo,
      kind: step.kind,
      plugin: step.plugin,
      plugin_version: step.pluginVersion,
      config: step.config ?? {},
      inputs,
    }, run.orgId, run.namespaceId);
  }

  private async appendStepFailed(
    trx: Parameters<Parameters<typeof withTransaction>[1]>[0],
    run: PipelineRun,
    step: PipelineStep,
    error: string,
    attemptNo: number,
    artifacts: StepArtifact[],
  ): Promise<void> {
    await this.appendEvent(trx, "pipeline.step.failed", "pipeline_step", step.id, 1, {
      run_id: String(run.id),
      step_id: String(step.id),
      step_no: step.stepNo,
      attempt_no: attemptNo,
      error,
      retryable: false,
      artifacts,
    }, run.orgId, run.namespaceId);
  }

  private async appendRunFailed(
    trx: Parameters<Parameters<typeof withTransaction>[1]>[0],
    run: PipelineRun,
    error: string,
    steps: PipelineStep[],
  ): Promise<void> {
    await this.appendEvent(trx, "pipeline.run.failed", "pipeline_run", run.id, runAggregateVersion(steps), {
      run_id: String(run.id),
      error,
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
