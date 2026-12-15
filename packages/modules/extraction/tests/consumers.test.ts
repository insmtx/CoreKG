import { describe, expect, it } from "vitest";
import { ConsumerRegistry } from "@corekg/framework";
import { registerExtractionConsumers } from "../src/application/consumers.js";

function eventOf(overrides: {
  org_id?: string;
  namespace_id?: string;
  space_id?: string;
  payload?: Record<string, unknown>;
}) {
  const namespaceId = overrides.namespace_id;
  const spaceId = overrides.space_id ?? (namespaceId === undefined ? "9" : undefined);
  return {
    event_id: "evt",
    event_type: "passage.created",
    event_version: 1,
    aggregate_type: "document",
    aggregate_id: "1",
    aggregate_version: 1,
    org_id: overrides.org_id ?? "7",
    ...(namespaceId === undefined ? {} : { namespace_id: namespaceId }),
    ...(spaceId === undefined ? {} : { space_id: spaceId }),
    occurred_at: "2026-12-15T00:00:00.000Z",
    trace_id: "trace",
    payload: overrides.payload ?? { document_version_id: "42", passage_count: 1 },
  };
}

function setup() {
  const calls: Array<Record<string, number>> = [];
  const registry = new ConsumerRegistry();
  registerExtractionConsumers(registry, {
    trigger: {
      async triggerVersion(input) {
        calls.push({ ...input });
        return undefined;
      },
    },
  });
  const handlers = registry.consumersFor("passage.created");
  return { calls, handler: handlers[0]!.handler, handlers };
}

describe("registerExtractionConsumers", () => {
  it("accepts a legacy space_id-only event as the namespace", async () => {
    const { calls, handler } = setup();
    await handler(eventOf({ space_id: "9" }) as never);
    expect(calls).toEqual([{ orgId: 7, namespaceId: 9, versionId: 42 }]);
  });

  it("prefers namespace_id when an event carries both namespace_id and space_id", async () => {
    const { calls, handler, handlers } = setup();
    await handler(eventOf({ namespace_id: "11", space_id: "9" }) as never);
    expect(handlers).toHaveLength(1);
    expect(calls).toEqual([{ orgId: 7, namespaceId: 11, versionId: 42 }]);
  });

  it("processes a namespace-only event once", async () => {
    const { calls, handler } = setup();
    await handler(eventOf({ namespace_id: "12" }) as never);
    expect(calls).toEqual([{ orgId: 7, namespaceId: 12, versionId: 42 }]);
  });

  it("rejects events without a valid document_version_id", async () => {
    const { handler } = setup();
    await expect(
      handler(eventOf({ payload: { document_version_id: "bad" } }) as never),
    ).rejects.toThrow("passage.created missing document_version_id");
    await expect(
      handler(eventOf({ payload: {} }) as never),
    ).rejects.toThrow("passage.created missing document_version_id");
  });

  it("rejects events without a valid org or namespace", async () => {
    const { handler } = setup();
    await expect(
      handler(eventOf({ space_id: "0" }) as never),
    ).rejects.toThrow("passage.created missing org_id or namespace_id");
    await expect(
      handler(eventOf({ namespace_id: "0" }) as never),
    ).rejects.toThrow("passage.created missing org_id or namespace_id");
    await expect(
      handler(eventOf({ org_id: "0", namespace_id: "9" }) as never),
    ).rejects.toThrow("passage.created missing org_id or namespace_id");
  });
});
