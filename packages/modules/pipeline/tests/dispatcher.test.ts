import { describe, expect, it } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import { ConsumerRegistry, createPluginRegistry } from "@corekg/framework";
import { registerPipelineDispatcher } from "../src/application/dispatcher.js";

const eventBase: EventEnvelope = {
  event_id: "evt-1",
  event_type: "pipeline.step.requested",
  event_version: 1,
  aggregate_type: "pipeline_step",
  aggregate_id: "9",
  aggregate_version: 1,
  org_id: "10",
  space_id: "20",
  occurred_at: "2026-12-08T00:00:00.000Z",
  trace_id: "trace-1",
  payload: {},
};

describe("pipeline dispatcher", () => {
  it("routes to the matching plugin handler", async () => {
    const consumers = new ConsumerRegistry();
    const plugins = createPluginRegistry();
    const seen: string[] = [];
    plugins.register(
      { name: "p", version: "1", kind: "parser", configSchema: undefined, inputs: [], outputs: [], supports: ["text"] },
      { handle: async (s) => { seen.push(`${s.runId}:${s.stepNo}`); } },
    );
    registerPipelineDispatcher(consumers, plugins);
    const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
    await handler({
      ...eventBase,
      event_type: "pipeline.step.requested",
      payload: { run_id: "1", step_id: "9", step_no: 2, kind: "parser", plugin: "p", plugin_version: "1" },
    });
    expect(seen).toEqual(["1:2"]);
  });

  it("throws on unknown plugin so outbox retries", async () => {
    const consumers = new ConsumerRegistry();
    registerPipelineDispatcher(consumers, createPluginRegistry());
    const handler = consumers.consumersFor("pipeline.step.requested")[0]!.handler;
    await expect(
      handler({
        ...eventBase,
        event_type: "pipeline.step.requested",
        payload: { run_id: "1", step_id: "9", step_no: 1, kind: "parser", plugin: "x", plugin_version: "1" },
      }),
    ).rejects.toThrow(/unknown plugin/);
  });
});
