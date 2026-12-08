import { describe, expect, it, vi } from "vitest";
import type { EventEnvelope } from "@corekg/contracts";
import { ConsumerRegistry } from "@corekg/framework";
import { registerPassageConsumers } from "../src/application/consumers.js";
import type { PassageIndexEnqueuer } from "../src/application/index-enqueuer.js";
import type { PassageService } from "../src/application/passage-service.js";

function envelope(payload: unknown): EventEnvelope {
  return {
    event_id: "e1",
    event_type: "document.parsed",
    event_version: 1,
    aggregate_type: "document",
    aggregate_id: "1",
    aggregate_version: 1,
    org_id: "1",
    space_id: "1",
    occurred_at: new Date().toISOString(),
    trace_id: "t1",
    payload,
  };
}

function setup() {
  const submit = vi.fn(async () => ({ created: true }));
  const registry = new ConsumerRegistry();
  registerPassageConsumers(registry, {
    enqueuer: { submit } as unknown as PassageIndexEnqueuer,
    service: {} as unknown as PassageService,
  });
  const [consumer] = registry.consumersFor("document.parsed");
  return { submit, handler: consumer!.handler };
}

describe("passage document.parsed consumer", () => {
  it("skips indexing for pipeline-managed parses", async () => {
    const { submit, handler } = setup();
    await handler(envelope({ kind: "text", version_id: "42", run_id: "7", step_no: 1 }));
    expect(submit).not.toHaveBeenCalled();
  });

  it("indexes legacy parses without run_id", async () => {
    const { submit, handler } = setup();
    await handler(envelope({ kind: "text", version_id: "42" }));
    expect(submit).toHaveBeenCalledWith(42);
  });
});
