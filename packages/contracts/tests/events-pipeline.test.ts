import { describe, expect, it } from "vitest";
import { eventSamples, parseEvent } from "../src/events/index.js";

const base = {
  event_id: "e1",
  event_version: 1,
  aggregate_type: "pipeline_step",
  aggregate_id: "12",
  aggregate_version: 1,
  org_id: "1",
  space_id: "2",
  occurred_at: new Date().toISOString(),
  trace_id: "t1",
};

const PIPELINE_EVENT_TYPES = [
  "pipeline.run.started",
  "pipeline.step.requested",
  "pipeline.step.completed",
  "pipeline.step.failed",
  "pipeline.run.completed",
  "pipeline.run.failed",
  "document.unpublished",
] as const;

describe("pipeline events", () => {
  it("accepts step requested", () => {
    expect(
      parseEvent({
        ...base,
        event_type: "pipeline.step.requested",
        payload: {
          run_id: "3",
          step_id: "12",
          step_no: 2,
          kind: "parser",
          plugin: "parser-router",
          plugin_version: "1.0.0",
        },
      }).event_type,
    ).toBe("pipeline.step.requested");
  });

  it("rejects missing step_no", () => {
    expect(() =>
      parseEvent({ ...base, event_type: "pipeline.step.requested", payload: { run_id: "3" } }),
    ).toThrow();
  });

  it("parses the sample payload for every new event type", () => {
    for (const event_type of PIPELINE_EVENT_TYPES) {
      expect(() =>
        parseEvent({ ...base, event_type, payload: eventSamples[event_type] }),
      ).not.toThrow();
    }
  });

  it("rejects a missing required field on a run event", () => {
    expect(() =>
      parseEvent({
        ...base,
        event_type: "pipeline.run.started",
        payload: { run_id: "3", profile_id: "1", profile_version: 1 },
      }),
    ).toThrow();
  });
});
