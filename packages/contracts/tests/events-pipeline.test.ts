import { describe, expect, it } from "vitest";
import { parseEvent } from "../src/events/index.js";

const base = {
  event_id: "e1",
  event_version: 1,
  aggregate_type: "pipeline_step",
  aggregate_id: "12",
  aggregate_version: 1,
  org_id: "1",
  namespace_id: "2",
  occurred_at: new Date().toISOString(),
  trace_id: "t1",
};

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
      parseEvent({
        ...base,
        event_type: "pipeline.step.requested",
        payload: { run_id: "3" },
      }),
    ).toThrow();
  });

  it("accepts run, failed and unpublished payloads", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      [
        "pipeline.run.started",
        { run_id: "3", document_version_id: "7", profile_id: "8", profile_version: 1 },
      ],
      ["pipeline.run.completed", { run_id: "3", document_version_id: "7" }],
      ["pipeline.run.failed", { run_id: "3", error: "boom" }],
      ["pipeline.run.blocked", { run_id: "3", error: "blocked" }],
      ["document.unpublished", { document_id: "1", version_id: "7", reason: "dup" }],
    ];
    for (const [eventType, payload] of cases) {
      expect(
        parseEvent({ ...base, event_type: eventType, payload }).event_type,
      ).toBe(eventType);
    }
  });
});

describe("plugin and database events", () => {
  it("accepts namespace plugin events", () => {
    const enabled = parseEvent({
      ...base,
      event_type: "namespace.plugin.enabled",
      payload: { namespace_id: "2", plugin_key: "document.tags", plugin_version: "1.0.0" },
    });
    expect(enabled.event_type).toBe("namespace.plugin.enabled");

    const configured = parseEvent({
      ...base,
      event_type: "namespace.plugin.configured",
      payload: {
        namespace_id: "2",
        plugin_key: "document.tags",
        plugin_version: "1.0.0",
        config_hash: "abc123",
      },
    });
    expect(configured.event_type).toBe("namespace.plugin.configured");
  });

  it("validates db.query.executed payload and rejects invalid hash", () => {
    const executed = parseEvent({
      ...base,
      event_type: "db.query.executed",
      payload: {
        connection_id: "1",
        actor_id: "2",
        row_count: 1,
        elapsed_ms: 4,
        sql_sha256: "a".repeat(64),
        truncated: false,
      },
    });
    expect(executed.event_type).toBe("db.query.executed");
    expect(() =>
      parseEvent({
        ...base,
        event_type: "db.query.executed",
        payload: {
          connection_id: "1",
          actor_id: "2",
          row_count: 1,
          elapsed_ms: 4,
          sql_sha256: "not-a-hash",
          truncated: false,
        },
      }),
    ).toThrow();
  });
});
