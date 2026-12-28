import { describe, expect, it } from "vitest";
import { eventRegistry, eventSamples, parseEvent } from "../src/events/index.js";

/** Graph core capability events (design 2026-12-26 §6.6); ids are internal decimal strings. */
function envelope(eventType: string, payload: unknown, aggregateType: string, aggregateId = "1") {
  return {
    event_id: "evt-graph-1",
    event_type: eventType,
    event_version: 1,
    aggregate_type: aggregateType,
    aggregate_id: aggregateId,
    aggregate_version: 2,
    org_id: "1",
    namespace_id: "2",
    occurred_at: "2026-12-26T10:00:00.000Z",
    trace_id: "trace-graph-1",
    payload,
  };
}

describe("graph event contracts", () => {
  it("parses ontology.updated with EOV binding fields", () => {
    const payload = {
      ontology_id: "1",
      version: 2,
      graph_id: "7",
      effective_ontology_version_id: "42",
      change_kind: "upgrade",
      content_hash: "abc123",
    };
    const parsed = parseEvent(envelope("ontology.updated", payload, "ontology"));
    expect(parsed.payload).toEqual(payload);
    // Legacy producers without the optional binding fields still pass.
    expect(() =>
      parseEvent(envelope("ontology.updated", { ontology_id: "1", version: 2 }, "ontology")),
    ).not.toThrow();
  });

  it("rejects invalid ontology.updated binding fields", () => {
    const base = { ontology_id: "1", version: 2 };
    const bad = [
      { ...base, change_kind: "sideways" },
      { ...base, effective_ontology_version_id: 42 },
      { ...base, graph_id: "public-id" },
      { ...base, content_hash: "" },
    ];
    for (const payload of bad) {
      expect(() => parseEvent(envelope("ontology.updated", payload, "ontology"))).toThrow();
    }
  });

  it("parses every new graph event sample through the envelope", () => {
    const aggregates: Record<string, string> = {
      "fact.updated": "fact",
      "event.created": "event",
      "event.updated": "event",
      "event.deprecated": "event",
      "graph.publish_policy.updated": "graph",
    };
    for (const [type, aggregate] of Object.entries(aggregates)) {
      const sample = eventSamples[type as keyof typeof eventSamples];
      expect(sample, type).toBeDefined();
      const parsed = parseEvent(envelope(type, sample, aggregate));
      expect(parsed.payload, type).toEqual(sample);
    }
  });

  it("accepts every revision change_kind on fact.updated and event.updated", () => {
    for (const kind of ["publish", "update", "deprecate", "restore", "conflict_mark"]) {
      expect(() =>
        eventRegistry["fact.updated"].parse({ fact_id: "1", version: 2, change_kind: kind }),
      ).not.toThrow();
      expect(() =>
        eventRegistry["event.updated"].parse({ event_id: "1", version: 2, change_kind: kind }),
      ).not.toThrow();
    }
  });

  it("rejects invalid fact/event revision payloads", () => {
    const bad: Array<[keyof typeof eventRegistry, unknown]> = [
      ["fact.updated", { fact_id: 1, version: 2, change_kind: "update" }],
      ["fact.updated", { fact_id: "1", version: 0, change_kind: "update" }],
      ["fact.updated", { fact_id: "1", version: 2, change_kind: "deleted" }],
      ["fact.updated", { fact_id: "1", change_kind: "update" }],
      ["event.created", { event_id: "evt-public" }],
      ["event.updated", { event_id: "1", version: 1 }],
      ["event.deprecated", {}],
    ];
    for (const [type, payload] of bad) {
      expect(() => eventRegistry[type].parse(payload), `${type} ${JSON.stringify(payload)}`).toThrow();
    }
  });

  it("rejects invalid graph.publish_policy.updated payloads", () => {
    expect(() => eventRegistry["graph.publish_policy.updated"].parse({ graph_id: "7" })).toThrow();
    expect(() =>
      eventRegistry["graph.publish_policy.updated"].parse({ graph_id: "7", policy_hash: "" }),
    ).toThrow();
    expect(() =>
      eventRegistry["graph.publish_policy.updated"].parse({ graph_id: "g7", policy_hash: "abc" }),
    ).toThrow();
  });

  it("keeps definition plaintext and knowledge content out of graph event samples", () => {
    const forbidden = ["value", "definition", "properties", "payload_text", "sql", "rows"];
    for (const type of [
      "fact.updated",
      "event.created",
      "event.updated",
      "event.deprecated",
      "graph.publish_policy.updated",
      "ontology.updated",
    ] as const) {
      const sample = eventSamples[type] as Record<string, unknown>;
      for (const key of forbidden) {
        expect(Object.keys(sample), type).not.toContain(key);
      }
    }
  });

  it("enforces envelope version, trace and timestamp on graph events", () => {
    const valid = envelope("fact.updated", eventSamples["fact.updated"], "fact");
    expect(() => parseEvent({ ...valid, event_version: 0 })).toThrow();
    expect(() => parseEvent({ ...valid, trace_id: "" })).toThrow();
    expect(() => parseEvent({ ...valid, occurred_at: "yesterday" })).toThrow();
    expect(() => parseEvent({ ...valid, aggregate_id: "not-a-number" })).toThrow();
  });
});
