import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { CurationService } from "../src/application/curation-service.js";
import type {
  CandidateStore,
  CurationRepository,
  NewPublishRecord,
  PublicationWriter,
  ReviewCandidate,
} from "../src/application/ports.js";
import type {
  CurationAuthenticator,
  CurationAuthorizer,
} from "../src/interfaces/curation.routes.js";
import { registerCurationRoutes } from "../src/interfaces/curation.routes.js";

const caller = { orgId: 1, userId: 9, kind: "user" as const };
const authenticator: CurationAuthenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const authorizer: CurationAuthorizer = { require: async () => undefined };

const candidate: ReviewCandidate = {
  id: 1,
  publicId: "cand1",
  orgId: 1,
  spaceId: 2,
  targetType: "relation",
  payload: { subject_name: "Alice" },
  confidence: 0.8,
  evidenceIds: [7],
  evidence: [
    { publicId: "ev1", content: "Alice works at Acme", page: 2, documentId: "doc1" },
  ],
  status: "proposed",
};

function setup() {
  const listInputs: Parameters<CandidateStore["list"]>[0][] = [];
  const records: NewPublishRecord[] = [];
  const store: CandidateStore = {
    list: async (input) => {
      listInputs.push(input);
      return [candidate];
    },
    find: async () => candidate,
    setStatus: async () => undefined,
  };
  const repository: CurationRepository = {
    decide: async () => undefined,
    insertPublishRecord: async (input) => {
      records.push(input);
    },
    listPublishRecords: async () => [],
  };
  const writer: PublicationWriter = {
    publish: async () => ({ status: "unsupported", reason: "unused" }),
    deprecate: async () => ({ targetId: 10, targetPublicId: "rel10" }),
  };
  const service = new CurationService(
    store,
    { find: async () => ({ id: 5, orgId: 1, spaceId: 2, ontologyId: 4, status: "active" }) },
    writer,
    repository,
  );
  const app = createServer({
    service: "curation-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerCurationRoutes(app, {
    service,
    directory: {
      find: async () => ({ id: 5, orgId: 1, spaceId: 2, ontologyId: 4, status: "active" }),
    },
    authenticator,
    authorizer,
  });
  return { app, listInputs, records };
}

describe("curation review routes", () => {
  it("forwards filters and returns public evidence without numeric ids", async () => {
    const { app, listInputs } = setup();
    const response = await app.inject({
      method: "GET",
      url: "/v3/graphs/g1/reviews?target_type=relation&min_confidence=0.5&max_confidence=0.9&limit=120",
    });
    expect(response.statusCode).toBe(200);
    expect(listInputs[0]).toMatchObject({
      targetType: "relation",
      minConfidence: 0.5,
      maxConfidence: 0.9,
      limit: 120,
    });
    const body = response.json();
    expect(body.items[0].evidence).toEqual([
      { public_id: "ev1", content: "Alice works at Acme", page: 2, document_id: "doc1" },
    ]);
    expect(body.items[0]).not.toHaveProperty("evidence_ids");
    await app.close();
  });

  it("rejects invalid review filters", async () => {
    const { app } = setup();
    const tooLarge = await app.inject({
      method: "GET",
      url: "/v3/graphs/g1/reviews?limit=201",
    });
    expect(tooLarge.statusCode).toBe(400);
    const badType = await app.inject({
      method: "GET",
      url: "/v3/graphs/g1/reviews?target_type=fact",
    });
    expect(badType.statusCode).toBe(400);
    const inverted = await app.inject({
      method: "GET",
      url: "/v3/graphs/g1/reviews?min_confidence=0.9&max_confidence=0.2",
    });
    expect(inverted.statusCode).toBe(400);
    await app.close();
  });

  it("deprecates by public id and rejects internal numeric target_id", async () => {
    const { app, records } = setup();
    const legacy = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "entity", target_id: 10 },
    });
    expect(legacy.statusCode).toBe(400);

    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "relation", target_public_id: "rel10", reason: "cleanup" },
    });
    expect(response.statusCode).toBe(204);
    expect(records[0]).toMatchObject({
      targetId: 10,
      targetPublicId: "rel10",
      action: "deprecate",
    });
    await app.close();
  });
});
