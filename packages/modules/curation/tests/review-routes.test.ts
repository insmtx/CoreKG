import { describe, expect, it } from "vitest";
import { candidateDetailSchema } from "@corekg/contracts";
import { AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import { CurationService } from "../src/application/curation-service.js";
import { PublishRecordService } from "../src/application/publish-record-service.js";
import type {
  CandidateStore,
  CurationRepository,
  NewPublishRecord,
  PublicationWriter,
  PublishRecordRestorer,
  ReviewCandidate,
  ReviewerRolePort,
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
const authCalls: Array<Record<string, unknown>> = [];
const authorizer: CurationAuthorizer = {
  require: async (input) => {
    authCalls.push({ ...input });
  },
};

const candidate: ReviewCandidate = {
  id: 1,
  publicId: "cand1",
  orgId: 1,
  namespaceId: 2,
  runPublicId: "run1",
  targetType: "relation",
  payload: { subject_name: "Alice" },
  confidence: 0.8,
  evidenceIds: [7],
  evidence: [
    { publicId: "ev1", content: "Alice works at Acme", page: 2, documentId: "doc1" },
  ],
  status: "proposed",
  version: 1,
  validationErrors: [],
  editedByPublicId: null,
  editedAt: null,
  effectiveOntologyPublicId: null,
  publications: [],
  createdBy: null,
};

const roles: ReviewerRolePort = { roleNames: async () => ["manager"] };
const restorer: PublishRecordRestorer = { restore: async () => ({ status: "not_found" }) };

function setup(gate?: NamespacePluginGate) {
  const listInputs: Parameters<CandidateStore["list"]>[0][] = [];
  const records: NewPublishRecord[] = [];
  const store: CandidateStore = {
    list: async (input) => {
      listInputs.push(input);
      return { items: [candidate], nextCursor: null };
    },
    find: async () => candidate,
    setStatus: async () => undefined,
    setValidationErrors: async () => undefined,
    recordPublications: async () => undefined,
    listPublications: async () => [],
  };
  const repository: CurationRepository = {
    decide: async () => undefined,
    insertPublishRecord: async (input) => {
      records.push(input);
      return { id: 100, publicId: "pub100" };
    },
    listPublishRecords: async () => ({ items: [], nextCursor: null }),
    findPublishRecord: async () => undefined,
  };
  const writer: PublicationWriter = {
    publish: async () => ({ status: "unsupported", reason: "unused" }),
    deprecate: async () => ({ targetId: 10, targetPublicId: "rel10", version: 2 }),
  };
  const directory = { find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }) };
  const service = new CurationService(store, directory, writer, repository);
  const app = createServer({
    service: "curation-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerCurationRoutes(app, {
    service,
    publishRecords: new PublishRecordService(repository, directory),
    directory,
    authenticator,
    authorizer,
    roles,
    restorer,
    ...(gate === undefined ? {} : { gate }),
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
    expect(body.items[0].namespace_id).toBe(2);
    expect(authCalls.at(-1)).toMatchObject({
      resourceType: "space",
      resourceId: 2,
      namespaceId: 2,
    });
    expect(body.items[0].evidence).toEqual([
      { public_id: "ev1", content: "Alice works at Acme", page: 2, document_id: "doc1" },
    ]);
    expect(body.items[0]).not.toHaveProperty("evidence_ids");
    // Contract lock (Task 2.6): the review serializer matches candidateDetailSchema.
    expect(body.items[0].evidence_count).toBe(1);
    expect(candidateDetailSchema.safeParse(body.items[0]).success).toBe(true);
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
      url: "/v3/graphs/g1/reviews?target_type=bogus",
    });
    expect(badType.statusCode).toBe(400);
    const inverted = await app.inject({
      method: "GET",
      url: "/v3/graphs/g1/reviews?min_confidence=0.9&max_confidence=0.2",
    });
    expect(inverted.statusCode).toBe(400);
    await app.close();
  });

  it("deprecates by public id and accepts the legacy numeric target_id", async () => {
    const { app, records } = setup();
    const legacy = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "entity", target_id: 10 },
    });
    expect(legacy.statusCode).toBe(204);
    expect(records[0]).toMatchObject({ targetId: 10, action: "deprecate" });

    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "relation", target_public_id: "rel10", reason: "cleanup" },
    });
    expect(response.statusCode).toBe(204);
    expect(records[1]).toMatchObject({
      targetId: 10,
      targetPublicId: "rel10",
      action: "deprecate",
    });
    await app.close();
  });

  it("falls back to a legacy graph namespaceId for authorization and responses", async () => {
    const { app } = setup();
    const directory = {
      find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }),
    };
    // Re-registering on a fresh app keeps the legacy-shaped directory isolated.
    const legacyApp = createServer({
      service: "curation-legacy-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    const listInputs: Parameters<CandidateStore["list"]>[0][] = [];
    const service = new CurationService(
      {
        list: async (input) => {
          listInputs.push(input);
          return { items: [candidate], nextCursor: null };
        },
        find: async () => candidate,
        setStatus: async () => undefined,
        setValidationErrors: async () => undefined,
        recordPublications: async () => undefined,
        listPublications: async () => [],
      },
      directory,
      { publish: async () => ({ status: "unsupported", reason: "unused" }), deprecate: async () => undefined },
      {
        decide: async () => undefined,
        insertPublishRecord: async () => ({ id: 100, publicId: "pub100" }),
        listPublishRecords: async () => ({ items: [], nextCursor: null }),
        findPublishRecord: async () => undefined,
      },
    );
    registerCurationRoutes(legacyApp, {
      service,
      publishRecords: new PublishRecordService(
        {
          decide: async () => undefined,
          insertPublishRecord: async () => ({ id: 100, publicId: "pub100" }),
          listPublishRecords: async () => ({ items: [], nextCursor: null }),
          findPublishRecord: async () => undefined,
        },
        directory,
      ),
      directory,
      authenticator,
      authorizer,
      roles,
      restorer,
    });
    const response = await legacyApp.inject({ method: "GET", url: "/v3/graphs/g1/reviews" });
    expect(response.statusCode).toBe(200);
    expect(listInputs[0]).toMatchObject({ namespaceId: 2 });
    expect(authCalls.at(-1)).toMatchObject({ namespaceId: 2, resourceId: 2 });
    await legacyApp.close();
    await app.close();
  });
 });

const disabledGate: NamespacePluginGate = {
  isEnabled: async () => false,
  isAnyEnabled: async () => false,
  requireEnabled: async (_ns, key) => {
    throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
  },
};

describe("curation semantic.graph gating", () => {
  it("blocks review, publish and deprecate writes and keeps reviews readable", async () => {
    const { app, records } = setup(disabledGate);
    const approve = await app.inject({
      method: "POST",
      url: "/v3/reviews/cand1/approve",
      payload: { reason: "ok" },
    });
    expect(approve.statusCode).toBe(409);
    expect(approve.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:semantic.graph",
    });
    const reject = await app.inject({
      method: "POST",
      url: "/v3/reviews/cand1/reject",
      payload: { reason: "no" },
    });
    expect(reject.statusCode).toBe(409);
    const publish = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/publish",
      payload: { candidate_ids: ["cand1"] },
    });
    expect(publish.statusCode).toBe(409);
    const deprecate = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "relation", target_public_id: "rel10" },
    });
    expect(deprecate.statusCode).toBe(409);
    const read = await app.inject({ method: "GET", url: "/v3/graphs/g1/reviews" });
    expect(read.statusCode).toBe(200);
    expect(records).toEqual([]);
    await app.close();
  });
});
