import { describe, expect, it } from "vitest";
import {
  EVENT_TYPES,
  eventEnvelopeSchema,
  eventRegistry,
  eventSamples,
  parseEvent,
} from "../src/events/index.js";

/** The authoritative list from docs/design/V3_1.6_事件.md. */
const AUTHORITATIVE_EVENT_TYPES = [
  "source.synced",
  "document.uploaded",
  "document.parsed",
  "document.parsed_failed",
  "document.version_created",
  "document.deleted",
  "document.purged",
  "document.published",
  "passage.created",
  "passage.invalidated",
  "index.switched",
  "acl.changed",
  "entity.created",
  "entity.updated",
  "entity.merged",
  "entity.deleted",
  "relation.created",
  "relation.updated",
  "relation.deleted",
  "fact.proposed",
  "fact.published",
  "fact.deprecated",
  "event.published",
  "ontology.updated",
  "review.decided",
  "evidence.created",
  "evidence.invalidated",
  "pipeline.run.started",
  "pipeline.step.requested",
  "pipeline.step.completed",
  "pipeline.step.failed",
  "pipeline.run.completed",
  "pipeline.run.failed",
  "pipeline.run.blocked",
  "document.unpublished",
  "namespace.plugin.enabled",
  "namespace.plugin.disabled",
  "namespace.plugin.configured",
  "db.query.executed",
  "db.statement.executed",
  "db.request.queued",
  "db.request.resolved",
  "database.grant.changed",
  "catalog.asset.registered",
  "catalog.asset.archived",
  "catalog.retention.changed",
  "agent.created",
  "agent.updated",
  "agent.archived",
  "storage.file.created",
  "storage.file.deleted",
  "storage.derivative.created",
  "memory.item.written",
  "memory.item.corrected",
  "memory.item.forgotten",
  "plugin_collection.registered",
  "plugin_query_source.updated",
  "query.run.executed",
  "query.result.saved",
] as const;

const envelope = {
  event_id: "evt-1",
  event_type: "document.uploaded",
  event_version: 1,
  aggregate_type: "document",
  aggregate_id: "42",
  aggregate_version: 1,
  org_id: "1",
  namespace_id: "2",
  occurred_at: "2026-12-04T10:00:00.000Z",
  trace_id: "trace-1",
  payload: { document_id: "42", version_id: "99", content_hash: "abc" },
};

describe("event contracts", () => {
  it("publishes exactly the authoritative event type list", () => {
    expect([...EVENT_TYPES].sort()).toEqual([...AUTHORITATIVE_EVENT_TYPES].sort());
  });

  it("has a parseable sample for every event type", () => {
    for (const type of AUTHORITATIVE_EVENT_TYPES) {
      expect(eventSamples[type], type).toBeDefined();
      expect(() => eventRegistry[type].parse(eventSamples[type]), type).not.toThrow();
    }
  });

  it("keeps sensitive database fields out of new event samples", () => {
    const forbidden = ["sql", "params", "result", "reason", "dsn", "rows"];
    for (const type of [
      "db.query.executed",
      "db.statement.executed",
      "db.request.queued",
      "db.request.resolved",
      "database.grant.changed",
      "query.run.executed",
      "query.result.saved",
    ]) {
      const sample = eventSamples[type as keyof typeof eventSamples] as Record<string, unknown>;
      for (const key of forbidden) {
        expect(Object.keys(sample), type).not.toContain(key);
      }
    }
    expect(() => parseEvent({ ...envelope, event_type: "db.statement.executed", payload: eventSamples["db.statement.executed"] })).not.toThrow();
    expect(() => parseEvent({ ...envelope, event_type: "db.request.queued", payload: eventSamples["db.request.queued"] })).not.toThrow();
    expect(() => parseEvent({ ...envelope, event_type: "db.request.resolved", payload: eventSamples["db.request.resolved"] })).not.toThrow();
    expect(() => parseEvent({ ...envelope, event_type: "database.grant.changed", payload: eventSamples["database.grant.changed"] })).not.toThrow();
  });

  it("validates an envelope and its typed payload", () => {
    expect(eventEnvelopeSchema.parse(envelope)).toEqual(envelope);
    const parsed = parseEvent(envelope);
    expect(parsed.event_type).toBe("document.uploaded");
    expect(parsed.payload).toEqual(envelope.payload);
  });

  it("rejects unknown event types", () => {
    expect(() => parseEvent({ ...envelope, event_type: "document.exploded" })).toThrow(
      /unknown event type/i,
    );
  });

  it("rejects a payload that does not match the event schema", () => {
    expect(() => parseEvent({ ...envelope, payload: { document_id: 42 } })).toThrow();
  });

  it("rejects malformed envelopes", () => {
    expect(() => eventEnvelopeSchema.parse({ ...envelope, event_version: 0 })).toThrow();
    expect(() => eventEnvelopeSchema.parse({ ...envelope, occurred_at: "yesterday" })).toThrow();
    expect(() => eventEnvelopeSchema.parse({ ...envelope, trace_id: "" })).toThrow();
  });
});
