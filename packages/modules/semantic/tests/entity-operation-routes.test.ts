import { describe, expect, it } from "vitest";
import { AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import type { EntityOperationService } from "../src/application/entity-operation-service.js";
import type { RevertInput } from "../src/application/entity-operation-ports.js";
import type { Authenticator, Authorizer } from "../src/interfaces/http.js";
import { registerEntityOperationRoutes } from "../src/interfaces/entity-operation.routes.js";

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

function server(options: {
  authorizer?: Authorizer;
  auth?: Authenticator;
  gate?: NamespacePluginGate;
  revertError?: AppError;
  missing?: boolean;
} = {}) {
  const calls = {
    namespace: [] as Array<{ orgId: number; publicId: string }>,
    revert: [] as RevertInput[],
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
      return revertResult;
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
});
