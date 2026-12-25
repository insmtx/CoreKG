import type {
  WorkflowRunDetailResponse,
  WorkflowRunListResponse,
  WorkflowRunSummaryResponse,
  WorkflowStepAttempt,
  WorkflowStepResponse,
} from "@corekg/contracts";
import { AppError, type StepArtifact } from "@corekg/framework";
import { isStepArtifact } from "../domain/artifacts.js";
import type { StepAttempt } from "../domain/run.js";
import type { PipelineOrchestrator } from "./orchestrator.js";
import type { ListRunsInput, PipelineRepository, RunListRow } from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("not_found", 404, "run_not_found");

/** input_ref/output_ref hold canonical artifact maps; legacy shapes yield no artifacts. */
const artifactsOf = (ref: unknown): StepArtifact[] => {
  if (typeof ref !== "object" || ref === null) {
    return [];
  }
  return Object.values(ref as Record<string, unknown>).filter(isStepArtifact);
};

const durationMsOf = (step: { startedAt?: Date | null; finishedAt?: Date | null }): number => {
  if (step.startedAt == null || step.finishedAt == null) {
    return 0;
  }
  return Math.max(0, step.finishedAt.getTime() - step.startedAt.getTime());
};

const summaryOf = (row: RunListRow): WorkflowRunSummaryResponse => ({
  id: row.run.publicId,
  status: row.run.status,
  current_step: row.run.currentStep,
  error: row.run.error,
  profile_id: row.profilePublicId,
  profile_name: row.profileName,
  profile_version: row.run.profileVersion,
  document_id: row.documentPublicId,
  document_title: row.documentTitle,
  started_at: row.run.startedAt?.toISOString() ?? null,
  finished_at: row.run.finishedAt?.toISOString() ?? null,
});

const attemptOf = (attempt: StepAttempt): WorkflowStepAttempt => ({
  attempt_no: attempt.attemptNo,
  status: attempt.status,
  error: attempt.error,
  started_at: attempt.startedAt.toISOString(),
  finished_at: attempt.finishedAt?.toISOString() ?? null,
  lease_expires_at: attempt.leaseExpiresAt?.toISOString() ?? null,
});

export class RunService {
  constructor(
    private readonly repository: Pick<
      PipelineRepository,
      "listRuns" | "findRunDetail" | "findSteps" | "findAttempts"
    >,
    private readonly orchestrator?: Pick<PipelineOrchestrator, "retryStep">,
  ) {}

  async list(input: ListRunsInput): Promise<WorkflowRunListResponse> {
    const page = await this.repository.listRuns(input);
    return {
      items: page.items.map(summaryOf),
      total: page.total,
      offset: input.offset,
      limit: input.limit,
    };
  }

  async get(namespaceId: number, publicId: string): Promise<WorkflowRunDetailResponse> {
    const row = await this.repository.findRunDetail(namespaceId, publicId);
    if (row === undefined) {
      throw NOT_FOUND();
    }
    const steps = await this.repository.findSteps(row.run.id);
    return {
      ...summaryOf(row),
      steps: await Promise.all(
        steps.map(async (step): Promise<WorkflowStepResponse> => {
          const attempts = await this.repository.findAttempts(step.id);
          return {
            id: step.publicId ?? String(step.id),
            step_no: step.stepNo,
            kind: step.kind,
            plugin: step.plugin,
            plugin_version: step.pluginVersion,
            config: step.config,
            config_hash: step.configHash ?? "",
            status: step.status,
            input: step.input,
            output: step.output,
            error: step.error ?? "",
            duration_ms: durationMsOf(step),
            attempt_count: step.attemptCount ?? 0,
            attempts: attempts.map(attemptOf),
            artifacts: { input: artifactsOf(step.input), output: artifactsOf(step.output) },
          };
        }),
      ),
    };
  }

  async retry(namespaceId: number, publicId: string): Promise<WorkflowRunDetailResponse> {
    if (this.orchestrator === undefined) {
      throw new AppError("orchestrator_unavailable", 503, "orchestrator_unavailable");
    }
    await this.orchestrator.retryStep(publicId, namespaceId);
    return this.get(namespaceId, publicId);
  }
}
