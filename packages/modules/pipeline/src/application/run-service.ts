import type {
  WorkflowRunDetailResponse,
  WorkflowRunListResponse,
  WorkflowRunSummaryResponse,
  WorkflowStepResponse,
} from "@corekg/contracts";
import { AppError, type StepArtifact } from "@corekg/framework";
import { isStepArtifact } from "../domain/artifacts.js";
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

export class RunService {
  constructor(
    private readonly repository: Pick<
      PipelineRepository,
      "listRuns" | "findRunDetail" | "findSteps"
    >,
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
      steps: steps.map(
        (step): WorkflowStepResponse => ({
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
          attempts: [],
          artifacts: { input: artifactsOf(step.input), output: artifactsOf(step.output) },
        }),
      ),
    };
  }
}
