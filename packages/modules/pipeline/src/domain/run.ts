import type { StageKind } from "./profile.js";

export type RunStatus = "running" | "succeeded" | "blocked" | "failed" | "canceled";

export type StepStatus = "pending" | "running" | "succeeded" | "skipped" | "failed" | "blocked";

export interface PipelineRun {
  id: number;
  publicId: string;
  orgId: number;
  spaceId: number;
  documentId: number;
  documentVersionId: number;
  profileId: number;
  profileVersion: number;
  status: RunStatus;
  currentStep: number;
  error: string;
  startedAt: Date;
  finishedAt: Date | null;
}

export interface PipelineStep {
  id: number;
  stepNo: number;
  kind: StageKind;
  plugin: string;
  pluginVersion: string;
  config: unknown;
  status: StepStatus;
}

export function nextPending(steps: readonly PipelineStep[]): PipelineStep | undefined {
  return steps.filter((step) => step.status === "pending").sort((a, b) => a.stepNo - b.stepNo)[0];
}

export function advanceAfterComplete(
  steps: readonly PipelineStep[],
  stepNo: number,
): { next: number | undefined } {
  const next = nextPending(steps.filter((step) => step.stepNo > stepNo));
  return { next: next?.stepNo };
}
