import type { PluginKind } from "./profile.js";

export type RunStatus = "running" | "succeeded" | "blocked" | "failed" | "canceled";
export type StepStatus = "pending" | "running" | "succeeded" | "skipped" | "failed" | "blocked";

export interface PipelineStep {
  id: number;
  publicId?: string;
  runId?: number;
  orgId?: number;
  namespaceId?: number;
  stepNo: number;
  kind: PluginKind;
  plugin: string;
  pluginVersion: string;
  config: unknown;
  configHash?: string;
  status: StepStatus;
  input?: unknown;
  output?: unknown;
  error?: string;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  attemptCount?: number;
  leaseExpiresAt?: Date | null;
}

export type StepAttemptStatus = "running" | "succeeded" | "failed" | "timed_out";

/** One execution lease of a step; history is kept across retries (design §6.4). */
export interface StepAttempt {
  id?: number;
  stepId: number;
  attemptNo: number;
  status: StepAttemptStatus;
  error: string;
  startedAt: Date;
  finishedAt: Date | null;
  leaseExpiresAt: Date | null;
}

export interface PipelineRun {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  documentId: number;
  documentVersionId: number;
  profileId: number;
  profileVersion: number;
  status: RunStatus;
  currentStep: number;
  error: string;
  origin: "initial" | "reparse";
  idempotencyKey: string;
  fenceToken: number;
  planSnapshot: unknown;
  startedAt?: Date;
  finishedAt?: Date | null;
}

export function nextPending(steps: PipelineStep[]): PipelineStep | undefined {
  return [...steps]
    .filter((step) => step.status === "pending")
    .sort((left, right) => left.stepNo - right.stepNo)[0];
}

export function advanceAfterComplete(
  steps: PipelineStep[],
  stepNo: number,
): { next: number | undefined } {
  const next = nextPending(steps.filter((step) => step.stepNo > stepNo));
  return { next: next?.stepNo };
}
