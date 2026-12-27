import { describe, expect, it } from "vitest";
import { AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import type { GraphObjectSnapshot } from "@corekg/contracts";
import { CurationService } from "../src/application/curation-service.js";
import { PublishRecordService, publishRecordDiff } from "../src/application/publish-record-service.js";
import type {
  CandidateStore,
  CurationRepository,
  GraphRef,
  NewPublishRecord,
  PublicationWriter,
  PublishRecord,
  PublishRecordRestorer,
  RestoreOutcome,
  ReviewCandidate,
  ReviewerRolePort,
} from "../src/application/ports.js";
import type { CurationCaller } from "../src/interfaces/curation.routes.js";
import { registerCurationRoutes } from "../src/interfaces/curation.routes.js";

const T0 = "2026-12-27T00:00:00.000Z";

type EntitySnapshot = Extract<GraphObjectSnapshot, { target_type: "entity" }>;

function entitySnapshot(overrides: Partial<EntitySnapshot> = {}): EntitySnapshot {
  return {
    schema_version: 1,
    target_type: "entity",
    public_id: "ent10",
    class_id: 3,
    class_key: "person",
    name: "Alice",
    properties: { name: "Alice" },
    visibility: "space",
    status: "published",
    version: 1,
    confidence: null,
    merged_into: null,
    effective_ontology_version_id: "eov50",
    aliases: [{ alias: "Al", source: "extraction" }],
    ...overrides,
  };
}

function record(overrides: Partial<PublishRecord> = {}): PublishRecord {
  return {
    id: 100,
    publicId: "pub100",
    orgId: 1,
    namespaceId: 2,
    targetType: "entity",
    targetId: 10,
    targetPublicId: "ent10",
    version: 1,
    action: "publish",
    publishedBy: 9,
    changedByPublicId: "usr9",
    evidenceIds: [7],
    reason: "ok",
    createdAt: new Date(T0),
    snapshotBefore: null,
    snapshotAfter: entitySnapshot(),
    effectiveOntologyVersionId: 50,
    effectiveOntologyPublicId: "eov50",
    actorType: "user",
    auto: false,
    policyHash: null,
    restoredFrom: null,
    restoredFromPublicId: null,
    ...overrides,
  };
}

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

const publishedOutcome = {
  status: "published" as const,
  targetType: "entity" as const,
  targetId: 10,
  publicId: "ent10",
  version: 1,
  linkKind: "created" as const,
  related: [],
  snapshotBefore: null,
  snapshotAfter: entitySnapshot(),
  effectiveOntologyVersionId: 50,
};

interface SetupOptions {
  caller?: CurationCaller;
  graph?: Partial<GraphRef>;
  roleNames?: string[];
  candidates?: ReviewCandidate[];
  records?: PublishRecord[];
  restoreOutcome?: RestoreOutcome;
  gate?: NamespacePluginGate;
}

function setup(options: SetupOptions = {}) {
  const caller: CurationCaller = options.caller ?? { orgId: 1, userId: 9, kind: "user" };
  const graph: GraphRef = {
    id: 5,
    orgId: 1,
    namespaceId: 2,
    ontologyId: 4,
    status: "active",
    ...options.graph,
  };
  const candidates = options.candidates ?? [candidate()];
  const records = options.records ?? [record()];
  const inserted: NewPublishRecord[] = [];
  const publishCalls: Array<Parameters<PublicationWriter["publish"]>[0]> = [];
  const deprecateCalls: Array<Parameters<PublicationWriter["deprecate"]>[0]> = [];
  const statusCalls: Array<{ id: number; status: string }> = [];
  const listInputs: Array<Parameters<CurationRepository["listPublishRecords"]>[0]> = [];
  const roleInputs: Array<Parameters<ReviewerRolePort["roleNames"]>[0]> = [];
  const restoreCalls: Array<Parameters<PublishRecordRestorer["restore"]>[0]> = [];
  const authCalls: Array<Record<string, unknown>> = [];

  const store: CandidateStore = {
    list: async () => ({ items: candidates, nextCursor: null }),
    find: async (_orgId, publicId) => candidates.find((c) => c.publicId === publicId),
    setStatus: async (id, status) => {
      statusCalls.push({ id, status });
    },
    setValidationErrors: async () => undefined,
    recordPublications: async () => undefined,
    listPublications: async () => [],
  };
  const repository: CurationRepository = {
    decide: async () => undefined,
    insertPublishRecord: async (input) => {
      inserted.push(input);
      return { id: 100, publicId: "pub100" };
    },
    listPublishRecords: async (input) => {
      listInputs.push(input);
      return { items: records, nextCursor: "99" };
    },
    findPublishRecord: async (orgId, publicId) =>
      records.find((r) => r.orgId === orgId && r.publicId === publicId),
  };
  const writer: PublicationWriter = {
    publish: async (input) => {
      publishCalls.push(input);
      return publishedOutcome;
    },
    deprecate: async (input) => {
      deprecateCalls.push(input);
      return {
        targetId: 10,
        targetPublicId: "rel10",
        version: 2,
        snapshotBefore: entitySnapshot({ status: "published" }),
        snapshotAfter: entitySnapshot({ status: "deprecated", version: 2 }),
        effectiveOntologyVersionId: 50,
      };
    },
  };
  const roles: ReviewerRolePort = {
    roleNames: async (input) => {
      roleInputs.push(input);
      return options.roleNames ?? ["manager"];
    },
  };
  const restorer: PublishRecordRestorer = {
    restore: async (input) => {
      restoreCalls.push(input);
      return options.restoreOutcome ?? {
        status: "restored",
        record: record({ action: "restore", restoredFrom: 100, restoredFromPublicId: "pub100" }),
        targetType: "entity",
        targetPublicId: "ent10",
        version: 2,
      };
    },
  };
  const directory = { find: async () => graph };
  const service = new CurationService(store, directory, writer, repository);
  const publishRecords = new PublishRecordService(repository, directory);
  const app = createServer({
    service: "curation-publish-record-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerCurationRoutes(app, {
    service,
    publishRecords,
    directory,
    authenticator: { authenticate: async () => undefined, principalOf: () => caller },
    authorizer: {
      require: async (input) => {
        authCalls.push({ ...input });
      },
    },
    roles,
    restorer,
    ...(options.gate === undefined ? {} : { gate: options.gate }),
  });
  return {
    app, service, inserted, publishCalls, deprecateCalls, statusCalls,
    listInputs, roleInputs, restoreCalls, authCalls,
  };
}

describe("reviewer role enforcement", () => {
  it("denies approve/reject/publish without the reviewer role but keeps deprecate open", async () => {
    const { app } = setup({ roleNames: ["viewer"] });
    for (const url of ["/v3/reviews/cand1/approve", "/v3/reviews/cand1/reject"]) {
      const response = await app.inject({ method: "POST", url, payload: { reason: "x" } });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: "reviewer_role_required" });
    }
    const publish = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/publish",
      payload: { candidate_ids: ["cand1"] },
    });
    expect(publish.statusCode).toBe(403);
    expect(publish.json()).toMatchObject({ code: "reviewer_role_required" });
    const deprecate = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "relation", target_public_id: "rel10" },
    });
    expect(deprecate.statusCode).toBe(204);
    await app.close();
  });

  it("owner satisfies the default manager requirement; manager does not satisfy owner", async () => {
    const owner = setup({ roleNames: ["owner"] });
    const ok = await owner.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} });
    expect(ok.statusCode).toBe(200);
    await owner.app.close();

    const managerOnly = setup({ roleNames: ["manager"], graph: { requireReviewerRole: "owner" } });
    const denied = await managerOnly.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} });
    expect(denied.statusCode).toBe(403);
    await managerOnly.app.close();

    const ownerRequired = setup({ roleNames: ["owner"], graph: { requireReviewerRole: "owner" } });
    const allowed = await ownerRequired.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} });
    expect(allowed.statusCode).toBe(200);
    await ownerRequired.app.close();
  });

  it("queries roles for the api_key subject and denies when apiKeyId is missing", async () => {
    const keyed = setup({
      caller: { orgId: 1, userId: 9, kind: "api_key", apiKeyId: 77 },
      roleNames: ["manager"],
    });
    const ok = await keyed.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} });
    expect(ok.statusCode).toBe(200);
    expect(keyed.roleInputs[0]).toMatchObject({ subjectType: "api_key", subjectId: 77, namespaceId: 2 });
    await keyed.app.close();

    const missing = setup({ caller: { orgId: 1, userId: 9, kind: "api_key" } });
    const denied = await missing.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} });
    expect(denied.statusCode).toBe(403);
    expect(missing.roleInputs).toEqual([]);
    await missing.app.close();
  });

  it("runs role checks after the plugin gate", async () => {
    const gate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async () => {
        throw new AppError("plugin_disabled", 409, "plugin_disabled:semantic.graph");
      },
    };
    const { app, roleInputs } = setup({ gate, roleNames: ["viewer"] });
    const response = await app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "plugin_disabled" });
    expect(roleInputs).toEqual([]);
    await app.close();
  });
});

describe("self-review separation", () => {
  const selfCandidate = candidate({ createdBy: 9 });

  it("blocks the submitter from approving their own candidate when configured", async () => {
    const { app, publishCalls } = setup({
      graph: { preventSelfReview: true },
      candidates: [selfCandidate],
    });
    const response = await app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "self_review_forbidden" });
    expect(publishCalls).toEqual([]);
    await app.close();
  });

  it("batch publish prechecks every candidate fail-closed before any write", async () => {
    const { app, publishCalls, statusCalls, inserted } = setup({
      graph: { preventSelfReview: true },
      candidates: [candidate(), candidate({ id: 2, publicId: "cand2", createdBy: 9 })],
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/publish",
      payload: { candidate_ids: ["cand1", "cand2"] },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "self_review_forbidden" });
    expect(publishCalls).toEqual([]);
    expect(statusCalls).toEqual([]);
    expect(inserted).toEqual([]);
    await app.close();
  });

  it("allows null creators, other creators, api_key callers and reject", async () => {
    const nullCreator = setup({ graph: { preventSelfReview: true }, candidates: [candidate()] });
    expect(
      (await nullCreator.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} })).statusCode,
    ).toBe(200);
    await nullCreator.app.close();

    const otherCreator = setup({
      graph: { preventSelfReview: true },
      candidates: [candidate({ createdBy: 8 })],
    });
    expect(
      (await otherCreator.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} })).statusCode,
    ).toBe(200);
    await otherCreator.app.close();

    const apiKey = setup({
      caller: { orgId: 1, userId: 9, kind: "api_key", apiKeyId: 77 },
      graph: { preventSelfReview: true },
      candidates: [selfCandidate],
    });
    expect(
      (await apiKey.app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} })).statusCode,
    ).toBe(200);
    await apiKey.app.close();

    const reject = setup({ graph: { preventSelfReview: true }, candidates: [selfCandidate] });
    expect(
      (await reject.app.inject({ method: "POST", url: "/v3/reviews/cand1/reject", payload: {} })).statusCode,
    ).toBe(200);
    await reject.app.close();
  });

  it("defaults to no self-review block when the graph omits the flag", async () => {
    const { app } = setup({ candidates: [selfCandidate] });
    expect(
      (await app.inject({ method: "POST", url: "/v3/reviews/cand1/approve", payload: {} })).statusCode,
    ).toBe(200);
    await app.close();
  });
});

describe("publish record list", () => {
  it("forwards filters and returns the public DTO page", async () => {
    const { app, listInputs } = setup();
    const response = await app.inject({
      method: "GET",
      url: "/v3/graphs/g1/publish-records?target_type=entity&target_public_id=ent10&action=publish&cursor=99&limit=20",
    });
    expect(response.statusCode).toBe(200);
    expect(listInputs[0]).toMatchObject({
      orgId: 1,
      namespaceId: 2,
      targetType: "entity",
      targetPublicId: "ent10",
      action: "publish",
      cursor: 99,
      limit: 20,
    });
    const body = response.json();
    expect(body.next_cursor).toBe("99");
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toEqual({
      public_id: "pub100",
      target_type: "entity",
      target_public_id: "ent10",
      version: 1,
      action: "publish",
      changed_by: "usr9",
      reason: "ok",
      created_at: T0,
      effective_ontology_version_id: "eov50",
      actor_type: "user",
      auto: false,
      policy_hash: null,
      restored_from: null,
    });
    await app.close();
  });

  it("defaults limit to 50 and rejects invalid filters", async () => {
    const { app, listInputs } = setup();
    const ok = await app.inject({ method: "GET", url: "/v3/graphs/g1/publish-records" });
    expect(ok.statusCode).toBe(200);
    expect(listInputs[0]).toMatchObject({ limit: 50 });
    for (const query of [
      "target_type=bogus",
      "action=bogus",
      "cursor=abc",
      "limit=0",
      "limit=201",
    ]) {
      const bad = await app.inject({ method: "GET", url: `/v3/graphs/g1/publish-records?${query}` });
      expect(bad.statusCode).toBe(400);
    }
    await app.close();
  });
});

describe("publish record detail", () => {
  it("returns snapshots and a top-level diff, authorized on the record namespace", async () => {
    const before = entitySnapshot();
    const after = entitySnapshot({ name: "Alicia", properties: { name: "Alicia", age: 30 } });
    const { app, authCalls } = setup({
      records: [record({ action: "update", snapshotBefore: before, snapshotAfter: after })],
    });
    const response = await app.inject({ method: "GET", url: "/v3/publish-records/pub100" });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.public_id).toBe("pub100");
    expect(body.snapshot_before).toEqual(before);
    expect(body.snapshot_after).toEqual(after);
    expect(body.diff).toEqual([
      { field: "name", before: "Alice", after: "Alicia" },
      { field: "properties", before: { name: "Alice" }, after: { name: "Alicia", age: 30 } },
    ]);
    expect(authCalls.at(-1)).toMatchObject({ action: "read", resourceType: "space", namespaceId: 2 });
    await app.close();
  });

  it("404s unknown records and records from another org", async () => {
    const { app } = setup();
    expect((await app.inject({ method: "GET", url: "/v3/publish-records/nope" })).statusCode).toBe(404);
    const foreign = setup({ records: [record({ orgId: 2 })] });
    expect((await foreign.app.inject({ method: "GET", url: "/v3/publish-records/pub100" })).statusCode).toBe(404);
    await foreign.app.close();
    await app.close();
  });

  it("legacy records without snapshots yield an empty diff", async () => {
    const { app } = setup({ records: [record({ snapshotBefore: null, snapshotAfter: null })] });
    const response = await app.inject({ method: "GET", url: "/v3/publish-records/pub100" });
    expect(response.statusCode).toBe(200);
    expect(response.json().diff).toEqual([]);
    expect(response.json().snapshot_before).toBeNull();
    await app.close();
  });
});

describe("publishRecordDiff", () => {
  it("publish records diff against null before", () => {
    const diff = publishRecordDiff(null, entitySnapshot());
    expect(diff).toContainEqual({ field: "name", before: null, after: "Alice" });
    expect(diff.every((entry) => entry.before === null)).toBe(true);
  });

  it("delete records diff against null after", () => {
    const diff = publishRecordDiff(entitySnapshot(), null);
    expect(diff).toContainEqual({ field: "name", before: "Alice", after: null });
    expect(diff.every((entry) => entry.after === null)).toBe(true);
  });

  it("compares properties as canonical JSON regardless of key order", () => {
    const a = entitySnapshot({ properties: { a: 1, b: { x: 1, y: 2 } } });
    const b = entitySnapshot({ properties: { b: { y: 2, x: 1 }, a: 1 } });
    expect(publishRecordDiff(a, b)).toEqual([]);
  });

  it("reports changed nested values once under their top-level field", () => {
    const a = entitySnapshot({ aliases: [{ alias: "Al", source: "extraction" }] });
    const b = entitySnapshot({ aliases: [{ alias: "Al", source: "manual" }] });
    expect(publishRecordDiff(a, b)).toEqual([
      { field: "aliases", before: a.aliases, after: b.aliases },
    ]);
  });

  it("both snapshots absent yields no entries", () => {
    expect(publishRecordDiff(null, null)).toEqual([]);
  });
});

describe("restore route", () => {
  it("restores through the semantic port and returns the new record summary", async () => {
    const { app, restoreCalls } = setup();
    const response = await app.inject({
      method: "POST",
      url: "/v3/publish-records/pub100/restore",
      payload: { reason: "undo" },
    });
    expect(response.statusCode).toBe(200);
    expect(restoreCalls[0]).toMatchObject({
      orgId: 1,
      recordPublicId: "pub100",
      actorId: 9,
      actorType: "user",
      reason: "undo",
    });
    const body = response.json();
    expect(body.target_type).toBe("entity");
    expect(body.target_public_id).toBe("ent10");
    expect(body.version).toBe(2);
    expect(body.publish_record).toMatchObject({ action: "restore", restored_from: "pub100", auto: false });
    await app.close();
  });

  it("maps restorer outcomes to 404/409/422/409", async () => {
    const cases: Array<[RestoreOutcome, number, string]> = [
      [{ status: "not_found" }, 404, "not_found"],
      [{ status: "snapshot_unavailable" }, 409, "snapshot_unavailable"],
      [{ status: "invalid", errors: [{ code: "unknown_class", object_type: "entity" }] }, 422, "restore_validation_failed"],
      [{ status: "conflict", reason: "live duplicate" }, 409, "restore_conflict"],
    ];
    for (const [outcome, status, code] of cases) {
      const { app } = setup({ restoreOutcome: outcome });
      const response = await app.inject({ method: "POST", url: "/v3/publish-records/pub100/restore", payload: {} });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toMatchObject({ code });
      if (outcome.status === "invalid") {
        expect(response.json().details.errors).toEqual(outcome.errors);
      }
      await app.close();
    }
  });

  it("404s unknown records before touching the restorer and caps reason length", async () => {
    const { app, restoreCalls } = setup();
    expect((await app.inject({ method: "POST", url: "/v3/publish-records/nope/restore", payload: {} })).statusCode).toBe(404);
    const tooLong = await app.inject({
      method: "POST",
      url: "/v3/publish-records/pub100/restore",
      payload: { reason: "x".repeat(2001) },
    });
    expect(tooLong.statusCode).toBe(400);
    expect(restoreCalls).toEqual([]);
    await app.close();
  });

  it("requires namespace write and the plugin gate before restoring", async () => {
    const gate: NamespacePluginGate = {
      isEnabled: async () => false,
      isAnyEnabled: async () => false,
      requireEnabled: async () => {
        throw new AppError("plugin_disabled", 409, "plugin_disabled:semantic.graph");
      },
    };
    const { app, restoreCalls, authCalls } = setup({ gate });
    const response = await app.inject({ method: "POST", url: "/v3/publish-records/pub100/restore", payload: {} });
    expect(response.statusCode).toBe(409);
    expect(restoreCalls).toEqual([]);
    expect(authCalls.at(-1)).toMatchObject({ action: "write", namespaceId: 2 });
    await app.close();
  });
});

describe("deprecate target resolution", () => {
  it("accepts the legacy numeric target_id and resolves it through the writer", async () => {
    const { app, deprecateCalls, inserted } = setup();
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "entity", target_id: 10, reason: "cleanup" },
    });
    expect(response.statusCode).toBe(204);
    expect(deprecateCalls[0]).toMatchObject({ targetId: 10, targetType: "entity" });
    expect(deprecateCalls[0]?.targetPublicId).toBeUndefined();
    expect(inserted[0]).toMatchObject({
      action: "deprecate",
      targetId: 10,
      targetPublicId: "rel10",
      version: 2,
    });
    expect(inserted[0]?.snapshotAfter).toMatchObject({ status: "deprecated" });
    await app.close();
  });

  it("rejects bodies with both or neither target identifier", async () => {
    const { app } = setup();
    const both = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "entity", target_id: 10, target_public_id: "ent10" },
    });
    expect(both.statusCode).toBe(400);
    const neither = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/deprecate",
      payload: { target_type: "entity" },
    });
    expect(neither.statusCode).toBe(400);
    await app.close();
  });
});

describe("approve record fields", () => {
  it("carries writer snapshots, EOV and actor defaults into the publish record", async () => {
    const { service, inserted } = setup();
    await service.approve(1, candidate(), 9, "ok");
    expect(inserted[0]).toMatchObject({
      action: "publish",
      publishedBy: 9,
      actorType: "user",
      auto: false,
      policyHash: null,
      effectiveOntologyVersionId: 50,
      snapshotBefore: null,
    });
    expect(inserted[0]?.snapshotAfter).toEqual(entitySnapshot());
  });

  it("records api_key actor type while keeping the user FK on published_by", async () => {
    const { service, inserted } = setup();
    await service.approve(1, candidate(), 9, "ok", "api_key");
    expect(inserted[0]).toMatchObject({ actorType: "api_key", publishedBy: 9, auto: false });
  });

  it("tolerates writer outcomes without snapshot fields (legacy fakes)", async () => {
    const { inserted } = setup();
    // The default fake writer carries snapshots; strip them via a bare service.
    const bare = new CurationService(
      {
        list: async () => ({ items: [], nextCursor: null }),
        find: async () => candidate(),
        setStatus: async () => undefined,
        setValidationErrors: async () => undefined,
        recordPublications: async () => undefined,
        listPublications: async () => [],
      },
      { find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }) },
      {
        publish: async () => ({
          status: "published",
          targetType: "entity",
          targetId: 10,
          publicId: "ent10",
          version: 1,
          linkKind: "created",
          related: [],
        }),
        deprecate: async () => undefined,
      },
      {
        decide: async () => undefined,
        insertPublishRecord: async (input) => {
          inserted.push(input);
          return { id: 100, publicId: "pub100" };
        },
        listPublishRecords: async () => ({ items: [], nextCursor: null }),
        findPublishRecord: async () => undefined,
      },
    );
    await bare.approve(1, candidate(), 9, "ok");
    expect(inserted.at(-1)).toMatchObject({
      snapshotBefore: null,
      snapshotAfter: null,
      effectiveOntologyVersionId: null,
      actorType: "user",
    });
  });
});
