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
    namespaceId: 2,
    targetType: "entity",
    payload: { class_id: 3, name: "Alice", properties: {} },
    confidence: 0.9,
    evidenceIds: [7],
    evidence: [],
    status: "proposed",
    ...overrides,
  };
}

function build(candidateObj: ReviewCandidate, outcome: "published" | "conflict" | "unsupported") {
  const statuses: string[] = [];
  const decisions: string[] = [];
  const records: NewPublishRecord[] = [];
  const listInputs: Parameters<CandidateStore["list"]>[0][] = [];
  const store: CandidateStore = {
    list: async (input) => {
      listInputs.push(input);
      return [candidateObj];
    },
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
        ? { status: "published", targetType: "entity", targetId: 10, publicId: "ent10", version: 1 }
        : outcome === "conflict"
          ? { status: "conflict", existingPublicId: "ent9" }
          : { status: "unsupported", reason: "entity_payload_invalid" };
    },
    deprecate: async () => ({ targetId: 10, targetPublicId: "ent9", version: 2 }),
  };
  const service = new CurationService(
    store,
    { find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }) },
    writer,
    repository,
  );
  return { service, statuses, decisions, records, published, listInputs };
}

describe("CurationService.approve", () => {
  it("publishes the candidate and writes a publish record", async () => {
    const { service, statuses, decisions, records, published } = build(candidate(), "published");
    const result = await service.approve(1, candidate(), 9, "ok");
    expect(result).toMatchObject({ decision: "approved", targetPublicId: "ent10" });
    expect(statuses).toEqual(["accepted"]);
    expect(decisions).toEqual(["approved"]);
    expect(records[0]).toMatchObject({
      action: "publish",
      namespaceId: 2,
      evidenceIds: [7],
      publishedBy: 9,
    });
    expect(decisions).toEqual(["approved"]);
    expect(published[0]).toMatchObject({
      namespaceId: 2,
      evidenceIds: [7],
      targetType: "entity",
    });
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

  it("deprecates facts by public id and records the resolved target id", async () => {
    const { service, records } = build(candidate({ targetType: "fact" }), "published");
    await service.deprecate(
      1,
      "graph-public",
      { targetType: "fact", targetPublicId: "ent9", reason: "superseded" },
      9,
    );
    expect(records[0]).toMatchObject({
      action: "deprecate",
      targetType: "fact",
      targetId: 10,
      targetPublicId: "ent9",
    });
  });
});

describe("CurationService.listReviews", () => {
  it("passes filters and limit through to the candidate store", async () => {
    const { service, listInputs } = build(candidate(), "published");
    await service.listReviews(1, "graph-public", {
      targetType: "relation",
      minConfidence: 0.7,
      maxConfidence: 0.9,
      limit: 100,
    });
    expect(listInputs[0]).toMatchObject({
      orgId: 1,
      namespaceId: 2,
      status: "proposed",
      targetType: "relation",
      minConfidence: 0.7,
      maxConfidence: 0.9,
      limit: 100,
    });
  });
});

describe("CurationService namespace handling", () => {
  it("accepts a legacy graph response that only carries namespaceId", async () => {
    const listInputs: Parameters<CandidateStore["list"]>[0][] = [];
    const ref = candidate();
    const store: CandidateStore = {
      list: async (input) => {
        listInputs.push(input);
        return [ref];
      },
      find: async () => ref,
      setStatus: async () => undefined,
    };
    const repository: CurationRepository = {
      decide: async () => undefined,
      insertPublishRecord: async () => undefined,
      listPublishRecords: async () => [],
    };
    const writer: PublicationWriter = {
      publish: async () => ({ status: "unsupported", reason: "unused" }),
      deprecate: async () => undefined,
    };
    const service = new CurationService(
      store,
      { find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }) },
      writer,
      repository,
    );

    await service.listReviews(1, "graph-public", {
      targetType: undefined,
      minConfidence: undefined,
      maxConfidence: undefined,
      limit: 20,
    });
    expect(listInputs[0]).toMatchObject({ namespaceId: 2 });
  });

  it("rejects batch publishing candidates from another namespace", async () => {
    const own = candidate({ publicId: "own", namespaceId: 2 });
    const foreign = candidate({ publicId: "foreign", namespaceId: 3 });
    const decisions: string[] = [];
    const records: NewPublishRecord[] = [];
    const published: string[] = [];
    const store: CandidateStore = {
      list: async () => [own],
      find: async (_orgId, publicId) => (publicId === "foreign" ? foreign : own),
      setStatus: async () => undefined,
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
    const writer: PublicationWriter = {
      publish: async (input) => {
        published.push(input.payload.name as string);
        return { status: "published", targetType: "entity", targetId: 10, publicId: "ent10", version: 1 };
      },
      deprecate: async () => undefined,
    };
    const service = new CurationService(
      store,
      { find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }) },
      writer,
      repository,
    );

    await expect(service.batchPublish(1, "graph-public", ["foreign"], 9, "")).rejects.toMatchObject(
      { status: 404 },
    );
    expect(decisions).toEqual([]);
    expect(records).toEqual([]);
    expect(published).toEqual([]);
  });
});
