import { describe, expect, it } from "vitest";
import { candidateValidationErrorSchema } from "@corekg/contracts";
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
    runPublicId: "run1",
    targetType: "entity",
    payload: { class_id: 3, name: "Alice", properties: {} },
    confidence: 0.9,
    evidenceIds: [7],
    evidence: [],
    status: "proposed",
    version: 1,
    validationErrors: [],
    editedByPublicId: null,
    editedAt: null,
    effectiveOntologyPublicId: null,
    publications: [],
    createdBy: null,
    ...overrides,
  };
}

function build(
  candidateObj: ReviewCandidate,
  outcome: "published" | "conflict" | "unsupported" | "invalid",
) {
  const statuses: string[] = [];
  const decisions: string[] = [];
  const records: NewPublishRecord[] = [];
  const listInputs: Parameters<CandidateStore["list"]>[0][] = [];
  const publicationInputs: Parameters<CandidateStore["recordPublications"]>[0][] = [];
  const errorSets: Array<{ id: number; errors: unknown[] }> = [];
  const store: CandidateStore = {
    list: async (input) => {
      listInputs.push(input);
      return { items: [candidateObj], nextCursor: null };
    },
    find: async () => candidateObj,
    setStatus: async (_id, status) => {
      statuses.push(status);
    },
    setValidationErrors: async (id, errors) => {
      errorSets.push({ id, errors });
    },
    recordPublications: async (input) => {
      publicationInputs.push(input);
    },
    listPublications: async () => [],
  };
  const repository: CurationRepository = {
    decide: async (input) => {
      decisions.push(input.decision);
    },
    insertPublishRecord: async (input) => {
      records.push(input);
      return { id: 100, publicId: "pub100" };
    },
    listPublishRecords: async () => ({ items: [], nextCursor: null }),
    findPublishRecord: async () => undefined,
  };
  const published: Array<Parameters<PublicationWriter["publish"]>[0]> = [];
  const writer: PublicationWriter = {
    publish: async (input) => {
      published.push(input);
      if (outcome === "published") {
        return {
          status: "published",
          targetType: "entity",
          targetId: 10,
          publicId: "ent10",
          version: 1,
          linkKind: "created",
          related: [{ targetType: "entity", targetId: 11, publicId: "ent11", linkKind: "updated" }],
        };
      }
      if (outcome === "conflict") return { status: "conflict", existingPublicId: "ent9" };
      if (outcome === "invalid") {
        return {
          status: "invalid",
          errors: [
            { code: "unknown_class", field: "class", object_type: "entity" },
            {
              code: "ontology_rule_violation",
              field: "name",
              message: "name must match the pattern",
              rule_id: 12,
              rule_kind: "property_regex",
              object_type: "entity",
            },
          ],
        };
      }
      return { status: "unsupported", reason: "relation_self_loop" };
    },
    deprecate: async () => ({ targetId: 10, targetPublicId: "ent9", version: 2 }),
  };
  const service = new CurationService(
    store,
    { find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }) },
    writer,
    repository,
  );
  return { service, statuses, decisions, records, published, listInputs, publicationInputs, errorSets };
}

describe("CurationService.approve", () => {
  it("publishes the candidate, records the decision and maps publications", async () => {
    const { service, statuses, decisions, records, published, publicationInputs } = build(
      candidate(),
      "published",
    );
    const result = await service.approve(1, candidate(), 9, "ok");
    expect(result).toMatchObject({ decision: "approved", targetPublicId: "ent10" });
    expect(statuses).toEqual(["published"]);
    expect(decisions).toEqual(["approved"]);
    expect(records[0]).toMatchObject({
      action: "publish",
      namespaceId: 2,
      evidenceIds: [7],
      publishedBy: 9,
    });
    expect(published[0]).toMatchObject({
      namespaceId: 2,
      evidenceIds: [7],
      targetType: "entity",
    });
    // Primary mapping carries the publish record; auxiliaries ride along.
    expect(publicationInputs).toEqual([
      {
        candidateId: 1,
        publishRecordId: 100,
        objects: [
          { targetType: "entity", targetId: 10, publicId: "ent10", linkKind: "created" },
          { targetType: "entity", targetId: 11, publicId: "ent11", linkKind: "updated" },
        ],
      },
    ]);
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

  it("persists validation errors and answers 422 without touching status", async () => {
    const { service, statuses, decisions, records, errorSets, publicationInputs } = build(
      candidate(),
      "invalid",
    );
    const failure = await service.approve(1, candidate(), 9, "").catch((error: unknown) => error);
    expect(failure).toMatchObject({
      status: 422,
      code: "candidate_validation_failed",
    });
    // Contract lock (Task 2.6): persisted + 422 errors stay snake_case wire shape.
    const expectedErrors = [
      { code: "unknown_class", field: "class", object_type: "entity" },
      {
        code: "ontology_rule_violation",
        field: "name",
        message: "name must match the pattern",
        rule_id: 12,
        rule_kind: "property_regex",
        object_type: "entity",
      },
    ];
    expect(errorSets).toEqual([{ id: 1, errors: expectedErrors }]);
    expect((failure as { details: { errors: unknown[] } }).details.errors).toEqual(expectedErrors);
    for (const error of expectedErrors) {
      expect(candidateValidationErrorSchema.safeParse(error).success).toBe(true);
    }
    expect(statuses).toEqual([]);
    expect(decisions).toEqual([]);
    expect(records).toHaveLength(0);
    expect(publicationInputs).toEqual([]);
  });

  it("is idempotent for an already published candidate", async () => {
    const publishedCandidate = candidate({ status: "published" });
    const { service, statuses } = build(publishedCandidate, "published");
    const result = await service.approve(1, publishedCandidate, 9, "");
    expect(result.decision).toBe("already");
    expect(statuses).toEqual([]);
  });

  it("refuses to publish a rejected candidate", async () => {
    const rejected = candidate({ status: "rejected" });
    const { service, statuses } = build(rejected, "published");
    await expect(service.approve(1, rejected, 9, "")).rejects.toMatchObject({
      status: 409,
      code: "candidate_not_publishable",
    });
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
      status: undefined,
      targetType: "relation",
      hasValidationErrors: undefined,
      minConfidence: 0.7,
      maxConfidence: 0.9,
      cursor: undefined,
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

  it("honors an explicit status filter", async () => {
    const { service, listInputs } = build(candidate(), "published");
    await service.listReviews(1, "graph-public", {
      status: "published",
      targetType: undefined,
      hasValidationErrors: true,
      minConfidence: undefined,
      maxConfidence: undefined,
      cursor: 42,
      limit: 10,
    });
    expect(listInputs[0]).toMatchObject({ status: "published", hasValidationErrors: true, cursor: 42 });
  });
});

describe("CurationService namespace handling", () => {
  it("accepts a legacy graph response that only carries namespaceId", async () => {
    const listInputs: Parameters<CandidateStore["list"]>[0][] = [];
    const ref = candidate();
    const store: CandidateStore = {
      list: async (input) => {
        listInputs.push(input);
        return { items: [ref], nextCursor: null };
      },
      find: async () => ref,
      setStatus: async () => undefined,
      setValidationErrors: async () => undefined,
      recordPublications: async () => undefined,
      listPublications: async () => [],
    };
    const repository: CurationRepository = {
      decide: async () => undefined,
      insertPublishRecord: async () => ({ id: 100, publicId: "pub100" }),
      listPublishRecords: async () => ({ items: [], nextCursor: null }),
      findPublishRecord: async () => undefined,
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
      status: undefined,
      targetType: undefined,
      hasValidationErrors: undefined,
      minConfidence: undefined,
      maxConfidence: undefined,
      cursor: undefined,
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
      list: async () => ({ items: [own], nextCursor: null }),
      find: async (_orgId, publicId) => (publicId === "foreign" ? foreign : own),
      setStatus: async () => undefined,
      setValidationErrors: async () => undefined,
      recordPublications: async () => undefined,
      listPublications: async () => [],
    };
    const repository: CurationRepository = {
      decide: async (input) => {
        decisions.push(input.decision);
      },
      insertPublishRecord: async (input) => {
        records.push(input);
        return { id: 100, publicId: "pub100" };
      },
      listPublishRecords: async () => ({ items: [], nextCursor: null }),
      findPublishRecord: async () => undefined,
    };
    const writer: PublicationWriter = {
      publish: async (input) => {
        published.push(input.payload.name as string);
        return {
          status: "published",
          targetType: "entity",
          targetId: 10,
          publicId: "ent10",
          version: 1,
          linkKind: "created",
          related: [],
        };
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
