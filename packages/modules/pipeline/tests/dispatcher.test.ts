import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { EventEnvelope } from "@corekg/contracts";
import {
  ConsumerRegistry,
  createPluginRegistry,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import { registerPipelineDispatcher } from "../src/application/dispatcher.js";
import type { PipelineRepository, Trx } from "../src/application/ports.js";

const fakeDb = {
  transaction: () => ({
    execute: <T>(fn: (trx: never) => Promise<T>) => fn({} as never),
  }),
} as unknown as Db;

const eventBase: EventEnvelope = {
  event_id: "e1",
  event_type: "pipeline.step.requested",
  event_version: 1,
  aggregate_type: "pipeline_step",
  aggregate_id: "9",
  aggregate_version: 1,
  org_id: "1",
  namespace_id: "2",
  space_id: "2",
  occurred_at: new Date().toISOString(),
  trace_id: "t1",
  payload: {},
};

function deps(failed: number[] = []) {
  const events: EventEnvelope[] = [];
  const repository = {
    markStepFailed: async (_trx: Trx, stepId: number, error: string) => {
      failed.push(stepId);
      return error.length > 0;
    },
  } as unknown as PipelineRepository;
  const outbox: OutboxWriter = {
    append: async (_trx: Trx, event: EventEnvelope) => {
      events.push(event);
    },
  };
  return { db: fakeDb, repository, outbox, events, failed };
}

describe("registerPipelineDispatcher", () => {
  it("routes to the matching plugin handler", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    const seen: string[] = [];
    plugins.register(
      {
        name: "p",
        version: "1",
        kind: "parser",
        configSchema: z.object({}),
        inputs: [],
        outputs: [],
        supports: ["text"],
      },
      {
        handle: async (step) => {
          seen.push(`${step.runId}:${step.stepNo}`);
        },
      },
    );
    const d = deps();
    registerPipelineDispatcher(consumers, plugins, d);
    const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
    await handler({
      ...eventBase,
      payload: {
        run_id: "1",
        step_id: "9",
        step_no: 2,
        kind: "parser",
        plugin: "p",
        plugin_version: "1",
      },
    });
    expect(seen).toEqual(["1:2"]);
  });

  it("records terminal failure on unknown plugin instead of retrying forever", async () => {
    const consumers = new ConsumerRegistry();
    const d = deps();
    registerPipelineDispatcher(consumers, createPluginRegistry(), d);
    const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
    await handler({
      ...eventBase,
      payload: {
        run_id: "1",
        step_id: "9",
        step_no: 1,
        kind: "parser",
        plugin: "x",
        plugin_version: "1",
      },
    });
    expect(d.failed).toEqual([9]);
    expect(d.events.map((event) => event.event_type)).toContain("pipeline.step.failed");
    expect(d.events[0]!.aggregate_id).toBe("9");
  });
});
