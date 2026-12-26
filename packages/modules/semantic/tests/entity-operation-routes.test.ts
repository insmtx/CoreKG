import { describe, expect, it } from "vitest";
import { AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import type { EntityOperationService } from "../src/application/entity-operation-service.js";
import type {
  EntityOperationResult,
  RevertInput,
  RevertResult,
} from "../src/application/entity-operation-ports.js";
import type { EntityOperationChange } from "../src/domain/entity-operations.js";
import type { ResolutionService } from "../src/application/resolution-service.js";
import type { ResolutionGenerationService } from "../src/application/resolution-generation.js";
import type { GraphService } from "../src/application/graph-service.js";
import type { Authenticator, Authorizer, NamespaceDirectory } from "../src/interfaces/http.js";
import { registerEntityOperationRoutes } from "../src/interfaces/entity-operation.routes.js";
import { registerResolutionRoutes } from "../src/interfaces/resolution.routes.js";
import { testAuthority } from "./support/acl.js";

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const unauthenticated: Authenticator = {
  authenticate: async () => {
    throw new AppError("unauthenticated", 401, "unauthenticated");
  },
  principalOf: () => caller,
};
const allowed: Authorizer = { require: async () => undefined };
const denied: Authorizer = {
  require: async () => {
    throw new AppError("forbidden", 403, "denied");
  },
};
const disabledGate: NamespacePluginGate = {
  isEnabled: async () => false,
  isAnyEnabled: async () => false,
  requireEnabled: async (_ns, key) => {
    throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
  },
};
const namespaceDirectory: NamespaceDirectory = {
  resolve: async (orgId, publicIds) => {
    if (orgId !== 1 || publicIds.some((id) => id !== "ns1")) {
      throw new AppError("not_found", 404, "namespace not found");
    }
    return publicIds.map(() => 2);
  },
};

const revertResult = {
  operationStatus: "partially_reverted" as const,
  restored: [{ targetType: "entity" as const, targetPublicId: "ent1" }],
  conflicts: [
    {
      target: { targetType: "relation" as const, targetPublicId: "rel1" },
      diff: { properties: { expected: {}, actual: { note: "external edit" } } },
    },
  ],
};

/** History fixtures deliberately carry internal ids; routes must strip them. */
const historyEntry = {
  operation: {
    id: 5,
    publicId: "op1",
    orgId: 1,
    namespaceId: 2,
    operationType: "merge" as const,
    status: "partially_reverted" as const,
    idempotencyKey: "resolution-merge:c1",
    actorId: 9,
    actorType: "user",
    reason: "same person",
    beforeSnapshot: null,
    afterSnapshot: null,
    reversesOperationId: null,
    retryOfOperationId: null,
    revertedByOperationId: null,
    revertStatus: "conflict" as const,
    revertSummary: {
      operationStatus: "partially_reverted",
      restored: [],
      conflicts: [
        {
          target: { targetType: "relation", targetPublicId: "rel1" },
          diff: { relationTypeId: { expected: 3, actual: 4 } },
        },
      ],
    },
    createdAt: new Date("2026-12-27T00:00:00.000000Z"),
  },
  actorPublicId: "usr9",
  reversesOperationPublicId: null,
  revertedByOperationPublicId: null,
};
const historyChanges: EntityOperationChange[] = [
  {
    id: 11,
    operationId: 5,
    targetType: "relation",
    targetId: 77,
    targetPublicId: "rel1",
    changeAction: "retarget",
    beforeState: { schemaVersion: 1, relationTypeId: 3, subjectPublicId: "ent1" },
    afterState: { schemaVersion: 1, relationTypeId: 3, subjectPublicId: "ent2" },
    beforeVersion: 1,
    afterVersion: 2,
    revertStatus: "conflict",
    revertResult: { current: { relationTypeId: 3 }, diff: { relationTypeId: { expected: 3, actual: 3 } } },
    createdAt: new Date("2026-12-27T00:00:00.000000Z"),
  },
];

function server(options: {
  authorizer?: Authorizer;
  auth?: Authenticator;
  gate?: NamespacePluginGate;
  revertError?: AppError;
  revertOverride?: RevertResult;
  missing?: boolean;
  readDenied?: boolean;
} = {}) {
  const calls = {
    namespace: [] as Array<{ orgId: number; publicId: string }>,
    revert: [] as RevertInput[],
    actions: [] as string[],
    gateKeys: [] as string[],
    list: [] as Array<{ orgId: number; namespaceId: number; entityPublicId?: string; limit?: number }>,
    detail: [] as Array<{ orgId: number; namespaceId: number; publicId: string }>,
  };
  const gate: NamespacePluginGate = options.gate ?? {
    isEnabled: async () => true,
    isAnyEnabled: async () => true,
    requireEnabled: async (_ns, key) => {
      calls.gateKeys.push(key);
    },
  };
  const authorizer: Authorizer = {
    require: async (input) => {
      calls.actions.push(input.action);
      return (options.authorizer ?? allowed).require(input);
    },
  };
  const operations = {
    async operationNamespace(orgId: number, publicId: string) {
      calls.namespace.push({ orgId, publicId });
      if (options.missing === true || orgId !== 1 || publicId !== "op1") {
        throw new AppError("not_found", 404, "entity operation not found");
      }
      return 2;
    },
    async revert(input: RevertInput) {
      calls.revert.push(input);
      if (options.revertError !== undefined) throw options.revertError;
      return options.revertOverride ?? revertResult;
    },
    async listOperations(
      ctx: { orgId: number; namespaceId: number },
      input: { entityPublicId?: string; limit?: number },
    ) {
      calls.list.push({ orgId: ctx.orgId, namespaceId: ctx.namespaceId, ...input });
      return [historyEntry];
    },
    async getOperation(ctx: { orgId: number; namespaceId: number }, publicId: string) {
      calls.detail.push({ orgId: ctx.orgId, namespaceId: ctx.namespaceId, publicId });
      if (publicId !== "op1") {
        throw new AppError("not_found", 404, "entity operation not found");
      }
      return { entry: historyEntry, changes: historyChanges };
    },
  } as unknown as EntityOperationService;
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerEntityOperationRoutes(app, {
    operations,
    authenticator: options.auth ?? authenticator,
    authorizer,
    authority: testAuthority(
      options.readDenied === true
        ? { require: async () => { throw new AppError("forbidden", 403, "denied"); } }
        : undefined,
    ),
    namespaceDirectory,
    gate,
  });
  return { app, calls };
}

const body = { idempotency_key: "revert-1", reason: "mistake" };

describe("entity operation routes", () => {
  it("POST revert authorizes write, checks the gate and returns public ids only", async () => {
    const { app, calls } = server();
    const response = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: body,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      operation_status: "partially_reverted",
      restored: [{ target_type: "entity", target_public_id: "ent1" }],
      conflicts: [
        {
          target: { target_type: "relation", target_public_id: "rel1" },
          diff: { properties: { expected: {}, actual: { note: "external edit" } } },
        },
      ],
    });
    expect(calls.namespace).toEqual([{ orgId: 1, publicId: "op1" }]);
    expect(calls.actions).toEqual(["write"]);
    expect(calls.gateKeys).toEqual(["semantic.graph"]);
    expect(calls.revert).toEqual([
      { operationPublicId: "op1", idempotencyKey: "revert-1", actorId: 9, reason: "mistake" },
    ]);
  });

  it("POST revert requires authentication", async () => {
    const { app, calls } = server({ auth: unauthenticated });
    const response = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: body,
    });
    expect(response.statusCode).toBe(401);
    expect(calls.revert).toEqual([]);
  });

  it("POST revert requires namespace write permission", async () => {
    const { app, calls } = server({ authorizer: denied });
    const response = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: body,
    });
    expect(response.statusCode).toBe(403);
    expect(calls.revert).toEqual([]);
  });

  it("POST revert is blocked by the plugin gate before any write", async () => {
    const { app, calls } = server({ gate: disabledGate });
    const response = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: body,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("plugin_disabled");
    expect(calls.revert).toEqual([]);
  });

  it("unknown or cross-org operations fail closed with 404", async () => {
    const { app, calls } = server({ missing: true });
    const response = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/ghost/revert",
      payload: body,
    });
    expect(response.statusCode).toBe(404);
    expect(calls.revert).toEqual([]);
  });

  it("POST revert validates the body strictly", async () => {
    const { app, calls } = server();
    const missing = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: { reason: "mistake" },
    });
    expect(missing.statusCode).toBe(400);
    const unknown = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: { ...body, bogus: true },
    });
    expect(unknown.statusCode).toBe(400);
    expect(calls.revert).toEqual([]);
  });

  it("surfaces an all-conflict revert as 409 with the conflict diffs", async () => {
    const conflicts = [
      { target: { targetType: "entity", targetPublicId: "ent1" }, diff: { status: { expected: "merged", actual: "deprecated" } } },
    ];
    const { app } = server({
      revertError: new AppError("conflict", 409, "revert restored no objects", { conflicts }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: body,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("conflict");
    expect(response.json().details.conflicts).toEqual(conflicts);
  });

  it("strips internal ids from revert conflict diffs in 200 and 409 responses", async () => {
    const dirtyDiff = {
      relationTypeId: { expected: 3, actual: 4 },
      properties: { expected: {}, actual: { note: "edit" } },
    };
    const ok = server({
      revertOverride: {
        operationStatus: "partially_reverted",
        restored: [],
        conflicts: [{ target: { targetType: "relation", targetPublicId: "rel1" }, diff: dirtyDiff }],
      },
    });
    const okResponse = await ok.app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: body,
    });
    expect(okResponse.statusCode).toBe(200);
    expect(okResponse.body).not.toContain("relationTypeId");
    expect(okResponse.json().conflicts[0].diff).toEqual({
      properties: { expected: {}, actual: { note: "edit" } },
    });

    const failed = server({
      revertError: new AppError("conflict", 409, "revert restored no objects", {
        conflicts: [{ target: { targetType: "relation", targetPublicId: "rel1" }, diff: dirtyDiff }],
      }),
    });
    const failedResponse = await failed.app.inject({
      method: "POST",
      url: "/v3/entity-operations/op1/revert",
      payload: body,
    });
    expect(failedResponse.statusCode).toBe(409);
    expect(failedResponse.body).not.toContain("relationTypeId");
  });

  it("GET history lists summaries with public ids only and pushes filters down", async () => {
    const { app, calls } = server();
    const response = await app.inject({
      method: "GET",
      url: "/v3/entity-operations?namespace_id=ns1&entity_id=ent1&limit=10",
    });
    expect(response.statusCode).toBe(200);
    expect(calls.list).toEqual([{ orgId: 1, namespaceId: 2, entityPublicId: "ent1", limit: 10 }]);
    expect(response.body).not.toContain("relationTypeId");
    expect(response.json()).toEqual({
      items: [
        {
          public_id: "op1",
          operation_type: "merge",
          status: "partially_reverted",
          revert_status: "conflict",
          reason: "same person",
          actor_type: "user",
          actor_public_id: "usr9",
          created_at: "2026-12-27T00:00:00.000Z",
          reverses_operation_public_id: null,
          reverted_by_operation_public_id: null,
        },
      ],
    });
  });

  it("GET history requires a namespace and read authorization", async () => {
    const { app, calls } = server();
    const missing = await app.inject({ method: "GET", url: "/v3/entity-operations" });
    expect(missing.statusCode).toBe(400);
    expect(calls.list).toEqual([]);
    const deniedServer = server({ readDenied: true });
    const deniedResponse = await deniedServer.app.inject({
      method: "GET",
      url: "/v3/entity-operations?namespace_id=ns1",
    });
    expect(deniedResponse.statusCode).toBe(403);
    expect(deniedServer.calls.list).toEqual([]);
    const unauth = server({ auth: unauthenticated });
    const unauthResponse = await unauth.app.inject({
      method: "GET",
      url: "/v3/entity-operations?namespace_id=ns1",
    });
    expect(unauthResponse.statusCode).toBe(401);
  });

  it("GET detail returns changes with field diffs and no internal bigints", async () => {
    const { app, calls } = server();
    const response = await app.inject({ method: "GET", url: "/v3/entity-operations/op1" });
    expect(response.statusCode).toBe(200);
    expect(calls.detail).toEqual([{ orgId: 1, namespaceId: 2, publicId: "op1" }]);
    expect(response.body).not.toContain("relationTypeId");
    expect(response.body).not.toContain('"targetId"');
    const json = response.json();
    expect(json.public_id).toBe("op1");
    expect(json.changes).toEqual([
      {
        target_type: "relation",
        target_public_id: "rel1",
        action: "retarget",
        before_version: 1,
        after_version: 2,
        revert_status: "conflict",
        revert_result: { current: {}, diff: {} },
        diff: { subjectPublicId: { expected: "ent1", actual: "ent2" } },
      },
    ]);
    expect(json.revert_summary.conflicts[0].diff).toEqual({});
  });

  it("GET detail fails closed with 404 for unknown or cross-org operations", async () => {
    const { app } = server();
    const response = await app.inject({ method: "GET", url: "/v3/entity-operations/ghost" });
    expect(response.statusCode).toBe(404);
    const missing = server({ missing: true });
    const missingResponse = await missing.app.inject({
      method: "GET",
      url: "/v3/entity-operations/op1",
    });
    expect(missingResponse.statusCode).toBe(404);
  });
});

const mergeResult: EntityOperationResult = {
  operationPublicId: "op1",
  canonicalPublicId: "ent1",
  affected: [{ targetType: "entity", targetPublicId: "ent2", action: "merge" }],
};
const splitResult: EntityOperationResult = {
  operationPublicId: "op2",
  affected: [{ targetType: "entity", targetPublicId: "ent3", action: "create" }],
};
const candidateView = {
  publicId: "c1",
  entityA: "ent1",
  entityB: "ent2",
  score: 0.9,
  method: "exact_name",
  status: "rejected" as const,
  explanation: null,
  matchInputHash: null,
  matcherVersion: null,
  promptVersion: null,
  decidedAt: "2026-12-27T00:00:00.000000Z",
  decidedBy: "usr9",
  reason: "different people",
};

function resolutionServer(options: {
  authorizer?: Authorizer;
  auth?: Authenticator;
  gate?: NamespacePluginGate;
  mergeConflictKey?: string;
} = {}) {
  const calls = {
    merge: [] as Array<Record<string, unknown>>,
    mergeEntities: [] as Array<Record<string, unknown>>,
    reject: [] as Array<Record<string, unknown>>,
    split: [] as Array<Record<string, unknown>>,
    candidates: [] as Array<Record<string, unknown>>,
    actions: [] as string[],
    gateKeys: [] as string[],
  };
  const gate: NamespacePluginGate = options.gate ?? {
    isEnabled: async () => true,
    isAnyEnabled: async () => true,
    requireEnabled: async (_ns, key) => {
      calls.gateKeys.push(key);
    },
  };
  const authorizer: Authorizer = {
    require: async (input) => {
      calls.actions.push(input.action);
      return (options.authorizer ?? allowed).require(input);
    },
  };
  const resolutions = {
    async candidateNamespace(orgId: number, publicId: string) {
      if (orgId !== 1 || publicId !== "c1") {
        throw new AppError("not_found", 404, "resolution candidate not found");
      }
      return 2;
    },
    async entityNamespace(orgId: number, publicId: string) {
      if (orgId !== 1 || publicId !== "ent1") {
        throw new AppError("not_found", 404, "entity not found");
      }
      return 2;
    },
    async merge(input: Record<string, unknown>) {
      calls.merge.push(input);
      if (options.mergeConflictKey !== undefined && input.idempotencyKey === options.mergeConflictKey) {
        throw new AppError("conflict", 409, "entity version moved");
      }
      return mergeResult;
    },
    async mergeEntities(input: Record<string, unknown>) {
      calls.mergeEntities.push(input);
      return mergeResult;
    },
    async reject(input: Record<string, unknown>) {
      calls.reject.push(input);
    },
    async split(input: Record<string, unknown>) {
      calls.split.push(input);
      return splitResult;
    },
    async candidates(input: Record<string, unknown>) {
      calls.candidates.push(input);
      return [candidateView];
    },
  } as unknown as ResolutionService;
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerResolutionRoutes(app, {
    resolutions,
    generation: {} as ResolutionGenerationService,
    graphs: {} as GraphService,
    authenticator: options.auth ?? authenticator,
    authorizer,
    namespaceDirectory,
    gate,
  });
  return { app, calls };
}

describe("resolution decision routes", () => {
  it("POST merge delegates to the atomic service and returns the operation result", async () => {
    const { app, calls } = resolutionServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: { reason: "same person" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      operation_public_id: "op1",
      canonical_public_id: "ent1",
      affected: [{ target_type: "entity", target_public_id: "ent2", action: "merge" }],
    });
    expect(calls.merge).toEqual([
      {
        orgId: 1,
        candidatePublicId: "c1",
        actorId: 9,
        reason: "same person",
      },
    ]);
    expect(calls.actions).toEqual(["write"]);
    expect(calls.gateKeys).toEqual(["semantic.graph"]);
  });

  it("POST merge passes an explicit key and retries conflicts with a new key on the same endpoint", async () => {
    const { app, calls } = resolutionServer({ mergeConflictKey: "k1" });
    const first = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: { reason: "same person", idempotency_key: "k1" },
    });
    expect(first.statusCode).toBe(409);
    const retry = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: { reason: "same person", idempotency_key: "k2" },
    });
    expect(retry.statusCode).toBe(200);
    expect(calls.merge.map((input) => input.idempotencyKey)).toEqual(["k1", "k2"]);
  });

  it("POST merge validates the body strictly and fails closed", async () => {
    const { app, calls } = resolutionServer();
    const noReason = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: {},
    });
    expect(noReason.statusCode).toBe(400);
    const bogus = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: { reason: "r", bogus: true },
    });
    expect(bogus.statusCode).toBe(400);
    const ghost = await app.inject({
      method: "POST",
      url: "/v3/resolutions/ghost/merge",
      payload: { reason: "r" },
    });
    expect(ghost.statusCode).toBe(404);
    expect(calls.merge).toEqual([]);
    const deniedServer = resolutionServer({ authorizer: denied });
    const deniedResponse = await deniedServer.app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: { reason: "r" },
    });
    expect(deniedResponse.statusCode).toBe(403);
    expect(deniedServer.calls.merge).toEqual([]);
    const unauth = resolutionServer({ auth: unauthenticated });
    const unauthResponse = await unauth.app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/merge",
      payload: { reason: "r" },
    });
    expect(unauthResponse.statusCode).toBe(401);
  });

  it("POST reject persists the decision audit through the service", async () => {
    const { app, calls } = resolutionServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/reject",
      payload: { reason: "different people" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    expect(calls.reject).toEqual([
      { orgId: 1, candidatePublicId: "c1", actorId: 9, reason: "different people" },
    ]);
    const withKey = await app.inject({
      method: "POST",
      url: "/v3/resolutions/c1/reject",
      payload: { reason: "r", idempotency_key: "k" },
    });
    expect(withKey.statusCode).toBe(400);
  });

  it("POST split delegates names or selections with an optional key and returns the operation result", async () => {
    const { app, calls } = resolutionServer();
    const legacy = await app.inject({
      method: "POST",
      url: "/v3/entities/ent1/split",
      payload: { names: ["Alice Smith"], reason: "not the same person" },
    });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).toEqual({
      operation_public_id: "op2",
      affected: [{ target_type: "entity", target_public_id: "ent3", action: "create" }],
    });
    expect(calls.split[0]).toEqual({
      orgId: 1,
      sourcePublicId: "ent1",
      names: ["Alice Smith"],
      actorId: 9,
      reason: "not the same person",
    });
    const selected = await app.inject({
      method: "POST",
      url: "/v3/entities/ent1/split",
      payload: {
        splits: [{ name: "Alice Smith", relations: ["rel1"], aliases: ["al1"] }],
        reason: "r",
        idempotency_key: "split-k",
      },
    });
    expect(selected.statusCode).toBe(200);
    expect(calls.split[1]).toEqual({
      orgId: 1,
      sourcePublicId: "ent1",
      splits: [{ name: "Alice Smith", relations: ["rel1"], aliases: ["al1"] }],
      actorId: 9,
      reason: "r",
      idempotencyKey: "split-k",
    });
  });

  it("POST entity merge delegates into the canonical target with write ACL and gate", async () => {
    const { app, calls } = resolutionServer();
    const response = await app.inject({
      method: "POST",
      url: "/v3/entities/ent1/merge",
      payload: { into: "ent2", reason: "same person" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      operation_public_id: "op1",
      canonical_public_id: "ent1",
      affected: [{ target_type: "entity", target_public_id: "ent2", action: "merge" }],
    });
    expect(calls.mergeEntities).toEqual([
      { orgId: 1, sourcePublicId: "ent1", intoPublicId: "ent2", actorId: 9, reason: "same person" },
    ]);
    expect(calls.actions).toEqual(["write"]);
    expect(calls.gateKeys).toEqual(["semantic.graph"]);
    const ghost = await app.inject({
      method: "POST",
      url: "/v3/entities/ghost/merge",
      payload: { into: "ent2", reason: "r" },
    });
    expect(ghost.statusCode).toBe(404);
    const bogus = await app.inject({
      method: "POST",
      url: "/v3/entities/ent1/merge",
      payload: { into: "ent2", reason: "r", bogus: 1 },
    });
    expect(bogus.statusCode).toBe(400);
  });

  it("GET candidates exposes the public-safe decision audit and optional status filter", async () => {
    const { app, calls } = resolutionServer();
    const response = await app.inject({
      method: "GET",
      url: "/v3/resolutions/candidates?namespace_id=ns1&status=rejected",
    });
    expect(response.statusCode).toBe(200);
    expect(calls.candidates).toEqual([{ orgId: 1, namespaceId: 2, status: "rejected" }]);
    expect(response.json().items[0]).toEqual({
      public_id: "c1",
      entity_a: "ent1",
      entity_b: "ent2",
      score: 0.9,
      method: "exact_name",
      status: "rejected",
      explanation: null,
      match_input_hash: null,
      matcher_version: null,
      prompt_version: null,
      decided_at: "2026-12-27T00:00:00.000000Z",
      decided_by: "usr9",
      reason: "different people",
    });
    const invalid = await app.inject({
      method: "GET",
      url: "/v3/resolutions/candidates?namespace_id=ns1&status=bogus",
    });
    expect(invalid.statusCode).toBe(400);
    const defaultFilter = await app.inject({
      method: "GET",
      url: "/v3/resolutions/candidates?namespace_id=ns1",
    });
    expect(defaultFilter.statusCode).toBe(200);
    expect(calls.candidates[1]).toEqual({ orgId: 1, namespaceId: 2 });
  });
});
