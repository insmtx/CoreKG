import { describe, expect, it } from "vitest";
import { parseEvent, type EventEnvelope } from "@corekg/contracts";
import type { Db } from "@corekg/framework";
import { PipelineOrchestrator } from "../src/application/orchestrator.js";
import type { PipelineRepository, Trx } from "../src/application/ports.js";
import type { ProcessingProfile } from "../src/domain/profile.js";
import type { PipelineRun, PipelineStep } from "../src/domain/run.js";

const trx = {} as Trx;
const fakeDb = (): Db =>
  ({
    transaction: () => ({ execute: (fn: (t: Trx) => Promise<unknown>) => fn(trx) }),
  }) as unknown as Db;

/** Validates every event through the real contract, then records it. */
class FakeOutbox {
  readonly events: EventEnvelope[] = [];
  async append(_trx: Trx, event: EventEnvelope): Promise<void> {
    this.events.push(parseEvent(event));
  }
  types(): string[] {
    return this.events.map((event) => event.event_type);
  }
}

const step = (
  no: number,
  status: PipelineStep["status"],
  config: unknown = {},
): PipelineStep => ({
  id: no * 10,
  stepNo: no,
  kind: "parser",
  plugin: "p",
  pluginVersion: "1",
  config,
  status,
});

const makeRun = (over: Partial<PipelineRun> = {}): PipelineRun => ({
  id: 1,
  publicId: "run-1",
  orgId: 10,
  spaceId: 20,
  documentId: 30,
  documentVersionId: 40,
  profileId: 50,
  profileVersion: 2,
  status: "running",
  currentStep: 0,
  error: "",
  startedAt: new Date(0),
  finishedAt: null,
  ...over,
});

const fakeRepo = (overrides: Partial<PipelineRepository>): PipelineRepository =>
  overrides as PipelineRepository;

const profile: ProcessingProfile = {
  id: 50,
  publicId: "profile-1",
  orgId: 10,
  spaceId: 20,
  name: "default",
  version: 2,
  contentKind: "text",
  stages: [],
  isDefault: false,
};

describe("PipelineOrchestrator", () => {
  it("emits next requested after completed", async () => {
    const steps = [step(1, "running"), step(2, "pending", { ocr: true })];
    const started: number[] = [];
    const repo = fakeRepo({
      findRunById: async () => makeRun(),
      findSteps: async () => steps,
      markStepCompleted: async (_t, id) => {
        steps.find((s) => s.id === id)!.status = "succeeded";
      },
      markStepRunning: async (_t, id) => {
        started.push(id);
      },
    });
    const outbox = new FakeOutbox();

    await new PipelineOrchestrator({ db: fakeDb(), repository: repo, outbox }).handleCompleted({
      run_id: "1",
      step_no: 1,
    });

    expect(outbox.types()).toEqual(["pipeline.step.requested"]);
    expect(started).toEqual([20]);
    expect(outbox.events[0]!.payload).toMatchObject({
      run_id: "1",
      step_id: "20",
      step_no: 2,
      plugin: "p",
      plugin_version: "1",
      config: { ocr: true },
    });
  });

  it("finishes run when last step completes", async () => {
    const steps = [step(1, "running")];
    const run = makeRun();
    const repo = fakeRepo({
      findRunById: async () => run,
      findSteps: async () => steps,
      markStepCompleted: async () => {},
      finishRun: async (_t, _id, status) => {
        run.status = status;
      },
    });
    const outbox = new FakeOutbox();

    await new PipelineOrchestrator({ db: fakeDb(), repository: repo, outbox }).handleCompleted({
      run_id: "1",
      step_no: 1,
    });

    expect(outbox.types()).toEqual(["pipeline.run.completed"]);
    expect(outbox.events[0]!.payload).toMatchObject({
      run_id: "1",
      document_version_id: "40",
    });
    expect(run.status).toBe("succeeded");
  });

  it("fails run on step failed", async () => {
    const steps = [step(1, "running")];
    const run = makeRun();
    const repo = fakeRepo({
      findRunById: async () => run,
      findSteps: async () => steps,
      markStepFailed: async (_t, id) => {
        steps.find((s) => s.id === id)!.status = "failed";
      },
      finishRun: async (_t, _id, status, error) => {
        run.status = status;
        run.error = error;
      },
    });
    const outbox = new FakeOutbox();

    await new PipelineOrchestrator({ db: fakeDb(), repository: repo, outbox }).handleFailed({
      run_id: "1",
      step_no: 1,
      error: "boom",
    });

    expect(outbox.types()).toContain("pipeline.run.failed");
    expect(outbox.events[0]!.payload).toMatchObject({ run_id: "1", error: "boom" });
    expect(run.status).toBe("failed");
    expect(run.error).toBe("boom");
  });

  it("emits run.failed only once when step failed is redelivered", async () => {
    const steps = [step(1, "running")];
    const run = makeRun();
    const repo = fakeRepo({
      findRunById: async () => run,
      findSteps: async () => steps,
      markStepFailed: async (_t, id) => {
        steps.find((s) => s.id === id)!.status = "failed";
      },
      finishRun: async (_t, _id, status, error) => {
        run.status = status;
        run.error = error;
      },
    });
    const outbox = new FakeOutbox();
    const orchestrator = new PipelineOrchestrator({ db: fakeDb(), repository: repo, outbox });

    await orchestrator.handleFailed({ run_id: "1", step_no: 1, error: "boom" });
    await orchestrator.handleFailed({ run_id: "1", step_no: 1, error: "boom" });

    expect(outbox.types()).toEqual(["pipeline.run.failed"]);
  });

  it("start creates the run and requests the first step", async () => {
    const steps = [step(1, "pending", { chunk: 512 }), step(2, "pending")];
    const started: number[] = [];
    const repo = fakeRepo({
      findRunByVersion: async () => undefined,
      createRun: async () => makeRun(),
      createSteps: async () => steps,
      markStepRunning: async (_t, id) => {
        started.push(id);
      },
    });
    const outbox = new FakeOutbox();

    const run = await new PipelineOrchestrator({
      db: fakeDb(),
      repository: repo,
      outbox,
    }).start({ orgId: 10, spaceId: 20, documentId: 30, documentVersionId: 40, profile });

    expect(run.id).toBe(1);
    expect(outbox.types()).toEqual(["pipeline.run.started", "pipeline.step.requested"]);
    expect(started).toEqual([10]);
    expect(outbox.events[0]!.payload).toMatchObject({
      run_id: "1",
      document_version_id: "40",
      profile_id: "50",
      profile_version: 2,
    });
    expect(outbox.events[1]!.payload).toMatchObject({
      step_id: "10",
      step_no: 1,
      config: { chunk: 512 },
    });
  });

  it("start returns the existing run without duplicating", async () => {
    const run = makeRun();
    let created = false;
    const repo = fakeRepo({
      findRunByVersion: async () => run,
      createRun: async () => {
        created = true;
        return run;
      },
    });
    const outbox = new FakeOutbox();

    const result = await new PipelineOrchestrator({
      db: fakeDb(),
      repository: repo,
      outbox,
    }).start({ orgId: 10, spaceId: 20, documentId: 30, documentVersionId: 40, profile });

    expect(result).toBe(run);
    expect(created).toBe(false);
    expect(outbox.types()).toEqual([]);
  });

  it("does not re-advance an already completed step", async () => {
    const steps = [step(1, "succeeded"), step(2, "pending")];
    const started: number[] = [];
    const repo = fakeRepo({
      findRunById: async () => makeRun(),
      findSteps: async () => steps,
      markStepRunning: async (_t, id) => {
        started.push(id);
      },
    });
    const outbox = new FakeOutbox();

    await new PipelineOrchestrator({ db: fakeDb(), repository: repo, outbox }).handleCompleted({
      run_id: "1",
      step_no: 1,
    });

    expect(outbox.types()).toEqual([]);
    expect(started).toEqual([]);
  });
});
