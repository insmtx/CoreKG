import { describe, expect, it } from "vitest";
import { CurationService } from "../src/application/curation-service.js";
import type {
  CandidateStore,
  CurationRepository,
  NewPublishRecord,
  PublicationWriter,
  ReviewCandidate,
} from "../src/application/ports.js";

function candidate(overrides: Partial<ReviewCandidate> = {}): ReviewCandidate {
  return {
    id: 1,
    publicId: "cand1",
    orgId: 1,
    spaceId: 2,
    targetType: "entity",
    payload: { class_id: 3, name: "Alice", properties: {} },
    confidence: 0.9,
    evidenceIds: [7],
    status: "proposed",
    ...overrides,
  };
}

function build(candidateObj: ReviewCandidate, outcome: "published" | "conflict" | "unsupported") {
  const statuses: string[] = [];
  const decisions: string[] = [];
  const records: NewPublishRecord[] = [];
  const store: CandidateStore = {
    list: async () => [candidateObj],
    find: async () => candidateObj,
    setStatus: async (_id, status) => {
      statuses.push(status);
    },
  };
  const repository: CurationRepository = {
    decide: async (input) => {
      decisions.push(input.decision);
    },
    insertPublishRecord: async (input) => {
      records.push(input);
    },
    listPublishRecords: async () => [],
  };
  const published: Array<Parameters<PublicationWriter["publish"]>[0]> = [];
  const writer: PublicationWriter = {
    publish: async (input) => {
      published.push(input);
      return outcome === "published"
        ? { status: "published", targetType: "entity", targetId: 10, publicId: "ent10" }
        : outcome === "conflict"
          ? { status: "conflict", existingPublicId: "ent9" }
          : { status: "unsupported", reason: "entity_payload_invalid" };
    },
    deprecate: async () => ({ targetPublicId: "ent9" }),
  };
  const service = new CurationService(
    store,
    { find: async () => ({ id: 5, orgId: 1, spaceId: 2, ontologyId: 4, status: "active" }) },
    writer,
    repository,
  );
  return { service, statuses, decisions, records, published };
}

describe("CurationService.approve", () => {
  it("publishes the candidate and writes a publish record", async () => {
    const { service, statuses, decisions, records, published } = build(candidate(), "published");
    const result = await service.approve(1, candidate(), 9, "ok");
    expect(result).toMatchObject({ decision: "approved", targetPublicId: "ent10" });
    expect(statuses).toEqual(["accepted"]);
    expect(decisions).toEqual(["approved"]);
    expect(records[0]).toMatchObject({ action: "publish", evidenceIds: [7], publishedBy: 9 });
    expect(published[0]).toMatchObject({ evidenceIds: [7], targetType: "entity" });
  });

  it("marks conflicts without overwriting", async () => {
    const { service, statuses, decisions, records } = build(candidate(), "conflict");
    const result = await service.approve(1, candidate(), 9, "");
    expect(result.decision).toBe("conflicted");
    expect(statuses).toEqual(["conflicted"]);
    expect(decisions).toEqual(["conflicted"]);
    expect(records).toHaveLength(0);
  });

  it("surfaces unpublishable payloads as a 409", async () => {
    const { service } = build(candidate(), "unsupported");
    await expect(service.approve(1, candidate(), 9, "")).rejects.toMatchObject({ status: 409 });
  });

  it("is idempotent for an already accepted candidate", async () => {
    const accepted = candidate({ status: "accepted" });
    const { service, statuses } = build(accepted, "published");
    const result = await service.approve(1, accepted, 9, "");
    expect(result.decision).toBe("already");
    expect(statuses).toEqual([]);
  });
});

describe("CurationService.reject", () => {
  it("rejects without publishing", async () => {
    const { service, statuses, records } = build(candidate(), "published");
    const result = await service.reject(1, candidate(), 9, "bad");
    expect(result.decision).toBe("rejected");
    expect(statuses).toEqual(["rejected"]);
    expect(records).toHaveLength(0);
  });

  it("deprecates facts and records the target public id", async () => {
    const { service, records } = build(candidate({ targetType: "fact" }), "published");
    await service.deprecate(
      1,
      "graph-public",
      { targetType: "fact", targetId: 10, reason: "superseded" },
      9,
    );
    expect(records[0]).toMatchObject({
      action: "deprecate",
      targetType: "fact",
      targetPublicId: "ent9",
    });
  });
});
