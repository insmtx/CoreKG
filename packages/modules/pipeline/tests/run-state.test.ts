import { describe, expect, it } from "vitest";
import { RunService } from "../src/application/run-service.js";
import type { PipelineRepository } from "../src/application/ports.js";
import {
  advanceAfterComplete,
  nextPending,
  type PipelineRun,
  type PipelineStep,
  type StepAttempt,
} from "../src/domain/run.js";

const step = (no: number, status: PipelineStep["status"]): PipelineStep => ({
  id: no,
  stepNo: no,
  kind: "parser",
  plugin: "p",
  pluginVersion: "1",
  config: {},
  status,
});

describe("advanceAfterComplete", () => {
  it("returns next pending step no", () => {
    expect(advanceAfterComplete([step(1, "succeeded"), step(2, "pending")], 1)).toEqual({
      next: 2,
    });
  });
  it("returns terminal when none left", () => {
    expect(advanceAfterComplete([step(1, "succeeded")], 1)).toEqual({ next: undefined });
  });
  it("nextPending returns lowest pending", () => {
    expect(nextPending([step(2, "pending"), step(1, "succeeded")])?.stepNo).toBe(2);
  });
});

describe("RunService attempts and retry", () => {
  const run: PipelineRun = {
    id: 7,
    publicId: "run1",
    orgId: 1,
    namespaceId: 2,
    documentId: 3,
    documentVersionId: 4,
    profileId: 5,
    profileVersion: 1,
    status: "failed",
    currentStep: 1,
    error: "boom",
    origin: "initial",
    idempotencyKey: "initial",
    fenceToken: 1,
    planSnapshot: {},
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    finishedAt: new Date("2026-01-01T00:00:03.000Z"),
  };
  const detailStep: PipelineStep = {
    id: 11,
    publicId: "step1",
    runId: 7,
    stepNo: 1,
    kind: "parser",
    plugin: "parser-router",
    pluginVersion: "1.0.0",
    config: {},
    configHash: "abc",
    status: "failed",
    input: {},
    output: {},
    error: "boom",
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    finishedAt: new Date("2026-01-01T00:00:02.500Z"),
    attemptCount: 2,
  };
  const attempts: StepAttempt[] = [
    {
      id: 1,
      stepId: 11,
      attemptNo: 1,
      status: "failed",
      error: "boom",
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
      finishedAt: new Date("2026-01-01T00:00:01.000Z"),
      leaseExpiresAt: null,
    },
    {
      id: 2,
      stepId: 11,
      attemptNo: 2,
      status: "running",
      error: "",
      startedAt: new Date("2026-01-01T00:00:01.000Z"),
      finishedAt: null,
      leaseExpiresAt: new Date("2026-01-01T00:06:01.000Z"),
    },
  ];
  const repository = {
    listRuns: async () => ({ items: [], total: 0 }),
    findRunDetail: async (namespaceId: number, publicId: string) =>
      namespaceId === 2 && publicId === "run1"
        ? {
            run,
            profilePublicId: "pf1",
            profileName: "默认流程",
            documentPublicId: "doc1",
            documentTitle: "a.txt",
          }
        : undefined,
    findSteps: async () => [detailStep],
    findAttempts: async (stepId: number) =>
      stepId === 11 ? attempts : [],
  } as unknown as PipelineRepository;

  it("get maps attempt history, duration and attempt count per step", async () => {
    const service = new RunService(repository);
    const detail = await service.get(2, "run1");
    expect(detail.steps[0]).toMatchObject({
      duration_ms: 2500,
      attempt_count: 2,
      attempts: [
        {
          attempt_no: 1,
          status: "failed",
          error: "boom",
          started_at: "2026-01-01T00:00:00.000Z",
          finished_at: "2026-01-01T00:00:01.000Z",
          lease_expires_at: null,
        },
        {
          attempt_no: 2,
          status: "running",
          error: "",
          started_at: "2026-01-01T00:00:01.000Z",
          finished_at: null,
          lease_expires_at: "2026-01-01T00:06:01.000Z",
        },
      ],
    });
  });

  it("retry delegates to the orchestrator and returns the refreshed detail", async () => {
    const calls: Array<[string, number]> = [];
    const service = new RunService(repository, {
      retryStep: async (publicId, namespaceId) => {
        calls.push([publicId, namespaceId]);
        return { ...run, status: "running", error: "" };
      },
    });
    const detail = await service.retry(2, "run1");
    expect(calls).toEqual([["run1", 2]]);
    expect(detail.id).toBe("run1");
    expect(detail.steps).toHaveLength(1);
  });

  it("retry without an orchestrator is unavailable", async () => {
    const service = new RunService(repository);
    await expect(service.retry(2, "run1")).rejects.toMatchObject({
      code: "orchestrator_unavailable",
      status: 503,
    });
  });
});
