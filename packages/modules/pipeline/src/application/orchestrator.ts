import type { EventEnvelope, EventType } from "@corekg/contracts";
import {
  createId,
  getRequestContext,
  withTransaction,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { ProcessingProfile } from "../domain/profile.js";
import { advanceAfterComplete, type PipelineRun, type PipelineStep } from "../domain/run.js";
import type { PipelineRepository } from "./ports.js";

export interface StartPipelineInput {
  orgId: number;
  spaceId: number;
  documentId: number;
  documentVersionId: number;
  /** Already resolved by the composition root; no default lookup happens here. */
  profile: ProcessingProfile;
}

export interface StepCompletedEvent {
  run_id: string;
  step_no: number;
  outputs?: Record<string, unknown>;
}

export interface StepFailedEvent {
  run_id: string;
  step_no: number;
  error: string;
  retryable?: boolean;
}

export interface PipelineOrchestratorDeps {
  db: Db;
  repository: PipelineRepository;
  outbox: OutboxWriter;
  now?: () => Date;
}

/**
 * Drives the run ledger from `pipeline.step.completed` / `.failed` events.
 * State changes and emitted events share one transaction so a redelivered event
 * cannot double-advance (the step status is the idempotency key).
 */
export class PipelineOrchestrator {
  private readonly db: Db;
  private readonly repository: PipelineRepository;
  private readonly outbox: OutboxWriter;
  private readonly now: () => Date;

  constructor(deps: PipelineOrchestratorDeps) {
    this.db = deps.db;
    this.repository = deps.repository;
    this.outbox = deps.outbox;
    this.now = deps.now ?? (() => new Date());
  }

  /** Creates the run + steps and requests the first step. Returns the existing run on redelivery. */
  async start(input: StartPipelineInput): Promise<PipelineRun> {
    return withTransaction(this.db, async (trx) => {
      const existing = await this.repository.findRunByVersion(
        input.documentVersionId,
        input.profile.version,
      );
      if (existing !== undefined) return existing;

      const run = await this.repository.createRun(trx, {
        orgId: input.orgId,
        spaceId: input.spaceId,
        documentId: input.documentId,
        documentVersionId: input.documentVersionId,
        profileId: input.profile.id,
        profileVersion: input.profile.version,
      });
      const steps = await this.repository.createSteps(trx, run.id, input.profile.stages);

      await this.outbox.append(
        trx,
        this.envelope("pipeline.run.started", "pipeline_run", run.id, run.profileVersion, run, {
          run_id: String(run.id),
          document_version_id: String(run.documentVersionId),
          profile_id: String(run.profileId),
          profile_version: run.profileVersion,
        }),
      );

      const first = steps[0];
      if (first !== undefined) {
        await this.repository.markStepRunning(trx, first.id);
        await this.outbox.append(trx, this.stepRequested(run, first));
      }
      return run;
    });
  }

  async handleCompleted(event: StepCompletedEvent): Promise<void> {
    await withTransaction(this.db, async (trx) => {
      const run = await this.loadRun(event.run_id);
      const steps = await this.repository.findSteps(run.id);
      const step = steps.find((candidate) => candidate.stepNo === event.step_no);
      if (step === undefined) {
        throw new Error(`pipeline_step_not_found: run ${run.id} step ${event.step_no}`);
      }
      // Outbox may redeliver; the step status already reflects this completion.
      if (step.status === "succeeded") return;

      await this.repository.markStepCompleted(trx, step.id, event.outputs ?? {});

      const { next } = advanceAfterComplete(steps, event.step_no);
      if (next !== undefined) {
        const nextStep = steps.find((candidate) => candidate.stepNo === next);
        if (nextStep === undefined) {
          throw new Error(`pipeline_step_not_found: run ${run.id} step ${next}`);
        }
        await this.repository.markStepRunning(trx, nextStep.id);
        await this.outbox.append(trx, this.stepRequested(run, nextStep));
        return;
      }

      await this.repository.finishRun(trx, run.id, "succeeded", "");
      await this.outbox.append(
        trx,
        this.envelope(
          "pipeline.run.completed",
          "pipeline_run",
          run.id,
          steps.length + 1,
          run,
          { run_id: String(run.id), document_version_id: String(run.documentVersionId) },
        ),
      );
    });
  }

  async handleFailed(event: StepFailedEvent): Promise<void> {
    await withTransaction(this.db, async (trx) => {
      const run = await this.loadRun(event.run_id);
      // Outbox may redeliver; the run already reached its terminal failed state.
      if (run.status === "failed") return;
      const steps = await this.repository.findSteps(run.id);
      const step = steps.find((candidate) => candidate.stepNo === event.step_no);
      if (step === undefined) {
        throw new Error(`pipeline_step_not_found: run ${run.id} step ${event.step_no}`);
      }

      await this.repository.markStepFailed(trx, step.id, event.error);
      await this.repository.finishRun(trx, run.id, "failed", event.error);
      // The stage already emitted the terminal `pipeline.step.failed`; reacting to it
      // here must not emit it again. Only the run-level terminal event is new.
      await this.outbox.append(
        trx,
        this.envelope("pipeline.run.failed", "pipeline_run", run.id, steps.length + 1, run, {
          run_id: String(run.id),
          error: event.error,
        }),
      );
    });
  }

  private async loadRun(runId: string): Promise<PipelineRun> {
    const run = await this.repository.findRunById(Number(runId));
    if (run === undefined) throw new Error(`pipeline_run_not_found: ${runId}`);
    return run;
  }

  private stepRequested(run: PipelineRun, step: PipelineStep): EventEnvelope {
    return this.envelope("pipeline.step.requested", "pipeline_step", step.id, 1, run, {
      run_id: String(run.id),
      step_id: String(step.id),
      step_no: step.stepNo,
      kind: step.kind,
      plugin: step.plugin,
      plugin_version: step.pluginVersion,
      config: step.config,
    });
  }

  private envelope(
    eventType: EventType,
    aggregateType: string,
    aggregateId: number,
    aggregateVersion: number,
    run: PipelineRun,
    payload: Record<string, unknown>,
  ): EventEnvelope {
    return {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: aggregateType,
      aggregate_id: String(aggregateId),
      aggregate_version: aggregateVersion,
      org_id: String(run.orgId),
      space_id: String(run.spaceId),
      occurred_at: this.now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload,
    };
  }
}
