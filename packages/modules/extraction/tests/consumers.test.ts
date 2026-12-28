import { describe, expect, it } from "vitest";
import {
  AppError,
  ConsumerRegistry,
  createServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import { registerExtractionConsumers } from "../src/application/consumers.js";
import { registerExtractionRoutes } from "../src/interfaces/extraction.routes.js";
import type { ExtractionService } from "../src/application/extraction-service.js";
import type { CandidateService } from "../src/application/candidate-service.js";
import type {
  ExtractionAuthenticator,
  ExtractionAuthorizer,
} from "../src/interfaces/extraction.routes.js";

function eventOf(overrides: {
  org_id?: string;
  namespace_id?: string;
  payload?: Record<string, unknown>;
}) {
  const namespaceId = overrides.namespace_id;
  return {
    event_id: "evt",
    event_type: "passage.created",
    event_version: 1,
    aggregate_type: "document",
    aggregate_id: "1",
    aggregate_version: 1,
    org_id: overrides.org_id ?? "7",
    ...(namespaceId === undefined ? {} : { namespace_id: namespaceId }),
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
  it("processes a namespace event once", async () => {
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
      handler(eventOf({ namespace_id: "0" }) as never),
    ).rejects.toThrow("passage.created missing org_id or namespace_id");
    await expect(
      handler(eventOf({ namespace_id: "0" }) as never),
    ).rejects.toThrow("passage.created missing org_id or namespace_id");
    await expect(
      handler(eventOf({ org_id: "0", namespace_id: "9" }) as never),
    ).rejects.toThrow("passage.created missing org_id or namespace_id");
  });

  it("skips the run when semantic.graph is disabled for the namespace", async () => {
    const calls: Array<Record<string, number>> = [];
    const gate: NamespacePluginGate = {
      isEnabled: async (_ns, key) => key !== "semantic.graph",
      isAnyEnabled: async (_ns, keys) => keys.some((key) => key !== "semantic.graph"),
      requireEnabled: async (_ns, key) => {
        if (key === "semantic.graph") {
          throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
        }
      },
    };
    const registry = new ConsumerRegistry();
    registerExtractionConsumers(registry, {
      gate,
      trigger: {
        async triggerVersion(input) {
          calls.push({ ...input });
          return undefined;
        },
      },
    });
    const handler = registry.consumersFor("passage.created")[0]!.handler;
    await handler(eventOf({ namespace_id: "12" }) as never);
    expect(calls).toEqual([]);
  });

  it("creates the run when semantic.graph is active", async () => {
    const calls: Array<Record<string, number>> = [];
    const gate: NamespacePluginGate = {
      isEnabled: async () => true,
      isAnyEnabled: async () => true,
      requireEnabled: async () => undefined,
    };
    const registry = new ConsumerRegistry();
    registerExtractionConsumers(registry, {
      gate,
      trigger: {
        async triggerVersion(input) {
          calls.push({ ...input });
          return undefined;
        },
      },
    });
    const handler = registry.consumersFor("passage.created")[0]!.handler;
    await handler(eventOf({ namespace_id: "12" }) as never);
    expect(calls).toEqual([{ orgId: 7, namespaceId: 12, versionId: 42 }]);
  });
});

const disabledGate: NamespacePluginGate = {
  isEnabled: async () => false,
  isAnyEnabled: async () => false,
  requireEnabled: async (_ns, key) => {
    throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
  },
};

describe("extraction route gating", () => {
  const caller = { orgId: 7, userId: 9, kind: "user" as const };
  const graph = { id: 5, orgId: 7, namespaceId: 12, ontologyId: 4, status: "active" };

  function routeServer(gate: NamespacePluginGate) {
    const calls: string[] = [];
    const app = createServer({
      service: "extraction-gate-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerExtractionRoutes(app, {
      service: {
        async trigger() {
          calls.push("trigger");
          return [];
        },
        async list() {
          return { items: [], nextCursor: null };
        },
      } as unknown as ExtractionService,
      candidates: {} as CandidateService,
      directory: {
        find: async () => graph,
        findById: async () => graph,
      },
      authenticator: {
        authenticate: async () => undefined,
        principalOf: () => caller,
      } as ExtractionAuthenticator,
      authorizer: { require: async () => undefined } as ExtractionAuthorizer,
      gate,
    });
    return { app, calls };
  }

  it("blocks manual extraction triggers and keeps the list readable", async () => {
    const { app, calls } = routeServer(disabledGate);
    const post = await app.inject({
      method: "POST",
      url: "/v3/graphs/g5/extractions",
      payload: {},
    });
    expect(post.statusCode).toBe(409);
    expect(post.json()).toMatchObject({
      code: "plugin_disabled",
      message: "plugin_disabled:semantic.graph",
    });
    const list = await app.inject({ method: "GET", url: "/v3/graphs/g5/extractions" });
    expect(list.statusCode).toBe(200);
    expect(calls).toEqual([]);
    await app.close();
  });
});
