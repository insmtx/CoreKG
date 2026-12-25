import { describe, expect, it } from "vitest";
import { PostgresQueryCompiler, createQueryId } from "kysely";
import { z } from "zod";
import { AppError, createPluginCatalog, createServer, type Db } from "@corekg/framework";
import { NamespacePluginService } from "../src/application/plugin-service.js";
import type { NamespacePluginRepository, Trx } from "../src/application/ports.js";
import { registerPluginRoutes } from "../src/interfaces/plugin.routes.js";
import type { NamespacePluginRecord } from "../src/domain/namespace-plugin.js";

const catalog = createPluginCatalog([
  {
    key: "document.tags",
    version: "1.0.0",
    kinds: ["capability"],
    configSchema: z.strictObject({ limit: z.number().int().positive().optional() }),
    resourceTypes: ["tag_group", "tag"],
    stage: true,
    inputs: [
      {
        key: "document_version",
        type: "corekg.document.version",
        schemaVersion: "1.0",
        required: true,
        cardinality: "one",
      },
    ],
    outputs: [
      {
        key: "ir",
        type: "corekg.document.ir",
        schemaVersion: "1.0",
        required: true,
        cardinality: "one",
      },
    ],
    ui: { entry: "tags", settingsPage: "tags-settings" },
    defaultEnabled: true,
  },
]);

interface CompiledQuery {
  sql: string;
  parameters: readonly unknown[];
}

interface Harness {
  rows: Map<string, NamespacePluginRecord>;
  events: { event_type: string; payload: Record<string, unknown> }[];
  queries: CompiledQuery[];
  app: ReturnType<typeof createServer>;
}

function harness(options: { deny?: boolean } = {}): Harness {
  const rows = new Map<string, NamespacePluginRecord>();
  const events: Harness["events"] = [];
  const repository: NamespacePluginRepository = {
    listActive: async ({ orgId, namespaceId }) =>
      [...rows.values()].filter((r) => r.orgId === orgId && r.namespaceId === namespaceId),
    findActive: async ({ orgId, namespaceId, pluginKey }) =>
      rows.get(`${orgId}:${namespaceId}:${pluginKey}`),
    upsert: async (_trx: Trx, input) => {
      const record: NamespacePluginRecord = {
        id: rows.size + 1,
        status: "active",
        publicId: input.publicId,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        pluginKey: input.pluginKey,
        pluginVersion: input.pluginVersion,
        enabled: input.enabled,
        config: input.config,
        configHash: input.configHash,
      };
      rows.set(`${record.orgId}:${record.namespaceId}:${record.pluginKey}`, record);
      return record;
    },
  };
  const queries: CompiledQuery[] = [];
  const fakeTrx = {
    getExecutor() {
      return this;
    },
    withPlugins() {
      return this;
    },
    transformQuery(node: unknown) {
      return node;
    },
    compileQuery(node: Parameters<PostgresQueryCompiler["compileQuery"]>[0]) {
      return new PostgresQueryCompiler().compileQuery(node, createQueryId());
    },
    executeQuery: async (query: CompiledQuery) => {
      queries.push(query);
      return { rows: [], numAffectedRows: 0n };
    },
  };
  const db = {
    transaction: () => ({
      execute: async <T>(fn: (trx: Trx) => Promise<T>) => fn(fakeTrx as unknown as Trx),
    }),
  } as unknown as Db;
  const service = new NamespacePluginService({
    db,
    repository,
    catalog,
    outbox: {
      append: async (_trx, event) => {
        events.push(event as unknown as Harness["events"][number]);
      },
    },
  });
  const app = createServer({
    service: "plugin-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerPluginRoutes(app, {
    service,
    authenticator: {
      authenticate: async (request) => {
        if (request.headers.authorization !== "Bearer tok") {
          throw new AppError("unauthenticated", 401, "unauthenticated");
        }
      },
      principalOf: () => ({ kind: "user", userId: 7, orgId: 1 }),
    },
    spaces: {
      resolve: async (_orgId, publicIds) => (publicIds[0] === "sp1" ? [2] : []),
    },
    authorizer: {
      require: async () => {
        if (options.deny === true) {
          throw new AppError("forbidden", 403, "forbidden");
        }
      },
    },
  });
  return { rows, events, queries, app };
}

describe("plugin routes", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const { app } = harness();
    const response = await app.inject({ method: "GET", url: "/v3/namespaces/sp1/plugins" });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("rejects unauthorized callers with 403", async () => {
    const { app } = harness({ deny: true });
    const response = await app.inject({
      method: "GET",
      url: "/v3/namespaces/sp1/plugins",
      headers: { authorization: "Bearer tok" },
    });
    expect(response.statusCode).toBe(403);
    await app.close();
  });

  it("returns 404 for an unknown namespace public id", async () => {
    const { app } = harness();
    const response = await app.inject({
      method: "GET",
      url: "/v3/namespaces/nope/plugins",
      headers: { authorization: "Bearer tok" },
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it("maps manifest fields onto the list response", async () => {
    const { app } = harness();
    const response = await app.inject({
      method: "GET",
      url: "/v3/namespaces/sp1/plugins",
      headers: { authorization: "Bearer tok" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().items[0]).toEqual({
      key: "document.tags",
      name: "document.tags",
      version: "1.0.0",
      kinds: ["capability"],
      enabled: true,
      default_enabled: true,
      config: {},
      config_schema: {
        type: "object",
        properties: {
          limit: { type: "integer", exclusiveMinimum: 0, maximum: 9007199254740991 },
        },
        additionalProperties: false,
      },
      resource_types: ["tag_group", "tag"],
      stage: true,
      inputs: [
        {
          key: "document_version",
          type: "corekg.document.version",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      outputs: [
        {
          key: "ir",
          type: "corekg.document.ir",
          schemaVersion: "1.0",
          required: true,
          cardinality: "one",
        },
      ],
      ui: { entry: "tags", settings_page: "tags-settings" },
    });
    await app.close();
  });

  it("rejects an empty update body with 400 and toggles on valid body", async () => {
    const { rows, events, app } = harness();
    const empty = await app.inject({
      method: "PUT",
      url: "/v3/namespaces/sp1/plugins/document.tags",
      headers: { authorization: "Bearer tok" },
    });
    expect(empty.statusCode).toBe(400);

    const updated = await app.inject({
      method: "PUT",
      url: "/v3/namespaces/sp1/plugins/document.tags",
      headers: { authorization: "Bearer tok" },
      payload: { enabled: false },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({ key: "document.tags", enabled: false });
    expect(rows.size).toBe(1);
    expect(events.map((event) => event.event_type)).toEqual(["namespace.plugin.disabled"]);

    const missing = await app.inject({
      method: "PUT",
      url: "/v3/namespaces/sp1/plugins/unknown.key",
      headers: { authorization: "Bearer tok" },
      payload: { enabled: false },
    });
    expect(missing.statusCode).toBe(404);
    await app.close();
  });

  it("writes an audit row during plugin update without storing raw config", async () => {
    const { queries, app } = harness();
    const response = await app.inject({
      method: "PUT",
      url: "/v3/namespaces/sp1/plugins/document.tags",
      headers: { authorization: "Bearer tok" },
      payload: { enabled: true, config: { limit: 5 } },
    });
    expect(response.statusCode).toBe(200);
    const audit = queries.find((query) => query.sql.includes("insert into audit_logs"));
    expect(audit).toBeDefined();
    expect(audit?.parameters).toContain("namespace.plugin.configured");
    expect(audit?.parameters).toContain("namespace_plugin");
    const after = audit?.parameters.find(
      (value): value is string => typeof value === "string" && value.includes("config_hash"),
    );
    expect(after).toBeDefined();
    expect(after).not.toContain("limit");
    expect(JSON.parse(after as string)).toMatchObject({
      plugin_key: "document.tags",
      plugin_version: "1.0.0",
      enabled: true,
      config_hash: expect.any(String),
    });
    await app.close();
  });
});
