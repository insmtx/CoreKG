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
  const documentVersionArtifact = {
    key: "document_version",
    type: "corekg.document.version",
    schema_version: "1.0",
    cardinality: "one",
    value: { document_version_id: "7", document_id: "3", content_kind: "text", actor_id: 0 },
  };
  const irArtifact = {
    key: "ir",
    type: "corekg.document.ir",
    schema_version: "1.0",
    cardinality: "one",
    value: { ir_uri: "file:///ir.json" },
  };

  it("accepts step requested", () => {
    expect(
      parseEvent({
        ...base,
        event_type: "pipeline.step.requested",
        payload: {
          run_id: "3",
          step_id: "12",
          step_no: 2,
          attempt_no: 1,
          kind: "parser",
          plugin: "parser-router",
          plugin_version: "1.0.0",
          inputs: { document_version: documentVersionArtifact },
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

  it("requires attempt_no and artifacts on step completed", () => {
    const completed = {
      run_id: "3",
      step_id: "12",
      step_no: 1,
      attempt_no: 1,
      artifacts: [irArtifact],
      plugin: "parser-router",
      plugin_version: "1.0.0",
    };
    expect(
      parseEvent({ ...base, event_type: "pipeline.step.completed", payload: completed }).event_type,
    ).toBe("pipeline.step.completed");
    const noAttempt: Record<string, unknown> = { ...completed };
    delete noAttempt.attempt_no;
    expect(() =>
      parseEvent({ ...base, event_type: "pipeline.step.completed", payload: noAttempt }),
    ).toThrow();
    const noArtifacts: Record<string, unknown> = { ...completed };
    delete noArtifacts.artifacts;
    expect(() =>
      parseEvent({ ...base, event_type: "pipeline.step.completed", payload: noArtifacts }),
    ).toThrow();
    expect(() =>
      parseEvent({
        ...base,
        event_type: "pipeline.step.completed",
        payload: { ...completed, artifacts: [{ key: "ir" }] },
      }),
    ).toThrow();
  });

  it("requires attempt_no on step failed and accepts optional artifacts", () => {
    const failed = {
      run_id: "3",
      step_id: "12",
      step_no: 1,
      attempt_no: 1,
      error: "boom",
      retryable: false,
    };
    expect(
      parseEvent({ ...base, event_type: "pipeline.step.failed", payload: failed }).event_type,
    ).toBe("pipeline.step.failed");
    expect(
      parseEvent({
        ...base,
        event_type: "pipeline.step.failed",
        payload: { ...failed, artifacts: [irArtifact] },
      }).event_type,
    ).toBe("pipeline.step.failed");
    const noAttempt: Record<string, unknown> = { ...failed };
    delete noAttempt.attempt_no;
    expect(() =>
      parseEvent({ ...base, event_type: "pipeline.step.failed", payload: noAttempt }),
    ).toThrow();
  });

  it("accepts document.published with optional run_id", () => {
    expect(
      parseEvent({
        ...base,
        event_type: "document.published",
        payload: { document_id: "3", version_id: "7", run_id: "1" },
      }).event_type,
    ).toBe("document.published");
    expect(
      parseEvent({
        ...base,
        event_type: "document.published",
        payload: { document_id: "3", version_id: "7" },
      }).event_type,
    ).toBe("document.published");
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
