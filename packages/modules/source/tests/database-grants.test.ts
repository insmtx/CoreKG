import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createDb,
  createId,
  createServer,
  destroyDb,
  runMigrations,
  type Db,
  type NamespacePluginGate,
  type OutboxWriter,
} from "@corekg/framework";
import { parseEvent, type EventEnvelope } from "@corekg/contracts";
import { DatabaseGrantService } from "../src/application/database-grant-service.js";
import type {
  ApiKeyDirectory,
  ApiKeyDirectoryEntry,
  DatabaseGrantEffects,
  DatabaseGrantRepository,
} from "../src/application/database-grant-ports.js";
import type { Trx } from "../src/application/ports.js";
import type { DatabaseConnectionService } from "../src/application/connection-service.js";
import {
  effectiveGrantLevel,
  type DatabaseConnectionGrant,
} from "../src/domain/database-grant.js";
import type { DatabaseConnection } from "../src/domain/connection.js";
import { PostgresDatabaseGrantRepository } from "../src/infrastructure/postgres-database-grant.repository.js";
import { registerDatabaseRoutes } from "../src/interfaces/database.routes.js";

const connection: DatabaseConnection = {
  id: 5,
  publicId: "conn1",
  orgId: 1,
  namespaceId: 2,
  name: "orders",
  driver: "postgres",
  dsnRef: "SOURCE_ORDERS",
  schemaName: "public",
  allowedTables: [],
  status: "active",
  lastTestOk: null,
  lastTestedAt: null,
  createdBy: 1,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-02T00:00:00.000Z"),
};

const keys: ApiKeyDirectoryEntry[] = [
  { id: 11, publicId: "kp1", name: "alpha" },
  { id: 12, publicId: "kp2", name: "beta" },
  { id: 13, publicId: "kp3", name: "gamma" },
];

function fakeGrantRepository(): DatabaseGrantRepository & { rows: DatabaseConnectionGrant[] } {
  const rows: DatabaseConnectionGrant[] = [];
  let nextId = 1;
  const now = new Date("2026-01-03T00:00:00.000Z");
  const active = (orgId: number, namespaceId: number, connectionId: number) =>
    rows.filter(
      (row) =>
        row.orgId === orgId &&
        row.namespaceId === namespaceId &&
        row.connectionId === connectionId &&
        row.status === "active",
    );

  return {
    rows,
    async listActiveByConnection(orgId, namespaceId, connectionId) {
      return active(orgId, namespaceId, connectionId);
    },
    async upsertDefault(_trx, input) {
      const existing = active(input.orgId, input.namespaceId, input.connectionId).find(
        (row) => row.apiKeyId === null,
      );
      if (existing !== undefined) {
        existing.level = input.level;
        existing.updatedAt = now;
        return existing;
      }
      const created: DatabaseConnectionGrant = {
        id: nextId++,
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        apiKeyId: null,
        level: input.level,
        status: "active",
        createdBy: input.actorId,
        createdAt: now,
        updatedAt: now,
      };
      rows.push(created);
      return created;
    },
    async removeDefault(_trx, input) {
      for (const row of active(input.orgId, input.namespaceId, input.connectionId)) {
        if (row.apiKeyId === null) {
          row.status = "archived";
          row.updatedAt = now;
        }
      }
    },
    async upsertOverride(_trx, input) {
      const existing = active(input.orgId, input.namespaceId, input.connectionId).find(
        (row) => row.apiKeyId === input.apiKeyId,
      );
      if (existing !== undefined) {
        existing.level = input.level;
        existing.updatedAt = now;
        return existing;
      }
      const created: DatabaseConnectionGrant = {
        id: nextId++,
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        apiKeyId: input.apiKeyId,
        level: input.level,
        status: "active",
        createdBy: input.actorId,
        createdAt: now,
        updatedAt: now,
      };
      rows.push(created);
      return created;
    },
    async removeOverride(_trx, input) {
      for (const row of active(input.orgId, input.namespaceId, input.connectionId)) {
        if (row.apiKeyId === input.apiKeyId) {
          row.status = "archived";
          row.updatedAt = now;
        }
      }
    },
  };
}

function harness(options: { connection?: DatabaseConnection } = {}) {
  const currentConnection = options.connection ?? connection;
  const repository = fakeGrantRepository();
  const effectCalls: Array<Parameters<DatabaseGrantEffects["applyLevelChange"]>[1]> = [];
  const completeCalls: Array<Parameters<DatabaseGrantEffects["completeAccessRequest"]>[1]> = [];
  const effects: DatabaseGrantEffects = {
    async applyLevelChange(_trx, input) {
      effectCalls.push(input);
    },
    async completeAccessRequest(_trx, input) {
      completeCalls.push(input);
    },
  };
  const events: EventEnvelope[] = [];
  const outbox: OutboxWriter = {
    async append(_trx, event) {
      events.push(event);
    },
  };
  const directory: ApiKeyDirectory = {
    async resolve(orgId, publicIds) {
      if (orgId !== currentConnection.orgId) {
        return new Map();
      }
      const wanted = new Set(publicIds);
      return new Map(keys.filter((key) => wanted.has(key.publicId)).map((key) => [key.publicId, key]));
    },
    async list(orgId) {
      return orgId === currentConnection.orgId ? keys : [];
    },
  };
  const lookup = {
    async getByPublicId(orgId: number, namespaceId: number, publicId: string) {
      if (
        orgId !== currentConnection.orgId ||
        namespaceId !== currentConnection.namespaceId ||
        publicId !== currentConnection.publicId
      ) {
        throw new AppError(
          "database_connection_not_found",
          404,
          "database_connection_not_found",
        );
      }
      return currentConnection;
    },
  };
  const db = {
    transaction: () => ({
      execute: async <T>(fn: (trx: Trx) => Promise<T>): Promise<T> => fn({} as Trx),
    }),
  } as unknown as Db;
  const service = new DatabaseGrantService({
    db,
    repository,
    connections: lookup,
    apiKeys: directory,
    effects,
    outbox,
  });
  return { service, repository, effectCalls, completeCalls, events, lookup, directory, db };
}

describe("database grant levels", () => {
  it("resolves connection status, override and default precedence", () => {
    expect(effectiveGrantLevel("active", null, "read")).toBe("read");
    expect(effectiveGrantLevel("active", "ask", "read")).toBe("ask");
    expect(effectiveGrantLevel("active", "none", "write")).toBe("none");
    expect(effectiveGrantLevel("active", undefined, null)).toBe("none");
    expect(effectiveGrantLevel("active", null, "none")).toBe("none");
    expect(effectiveGrantLevel("disabled", "write", "read")).toBe("none");
    expect(effectiveGrantLevel("deleted", null, "write")).toBe("none");
  });
});

describe("database grant service", () => {
  it("invalidates only api keys whose effective level changes when default changes", async () => {
    const h = harness();
    await h.service.setApiKeyLevel({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      apiKeyPublicId: "kp1",
      level: "none",
      actorId: 7,
    });
    h.effectCalls.length = 0;
    h.events.length = 0;

    expect(
      await h.service.setDefault({
        orgId: 1,
        namespaceId: 2,
        connection: "conn1",
        actorId: 7,
        level: "read",
      }),
    ).toBe("read");
    expect(h.effectCalls).toEqual([
      { connectionId: 5, apiKeyId: 12, before: "none", after: "read" },
      { connectionId: 5, apiKeyId: 13, before: "none", after: "read" },
    ]);
    const event = h.events.at(-1);
    expect(event?.event_type).toBe("database.grant.changed");
    expect(event?.payload).toEqual({
      connection_id: "5",
      api_key_id: null,
      level: "read",
    });
    expect(() => parseEvent(event)).not.toThrow();

    h.effectCalls.length = 0;
    await h.service.setDefault({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      actorId: 7,
      level: "write",
    });
    expect(h.effectCalls).toEqual([
      { connectionId: 5, apiKeyId: 12, before: "read", after: "write" },
      { connectionId: 5, apiKeyId: 13, before: "read", after: "write" },
    ]);

    expect(
      await h.service.list(1, 2, "conn1"),
    ).toEqual({
      defaultLevel: "write",
      overrides: [{ apiKeyId: 11, apiKeyPublicId: "kp1", apiKeyName: "alpha", level: "none" }],
    });
  });

  it("applies override changes, request completion and effective-level effects", async () => {
    const h = harness();
    await h.service.setDefault({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      actorId: 7,
      level: "read",
    });
    h.effectCalls.length = 0;
    h.completeCalls.length = 0;
    h.events.length = 0;

    expect(
      await h.service.setApiKeyLevel({
        orgId: 1,
        namespaceId: 2,
        connection: "conn1",
        apiKeyPublicId: "kp2",
        level: "read",
        actorId: 7,
      }),
    ).toBe("read");
    expect(h.effectCalls).toEqual([]);

    expect(
      await h.service.setApiKeyLevel({
        orgId: 1,
        namespaceId: 2,
        connection: "conn1",
        apiKeyPublicId: "kp2",
        level: "ask",
        requestPublicId: "req1",
        actorId: 7,
      }),
    ).toBe("ask");
    expect(h.effectCalls).toEqual([
      { connectionId: 5, apiKeyId: 12, before: "read", after: "ask" },
    ]);
    expect(h.completeCalls).toEqual([
      { requestPublicId: "req1", apiKeyId: 12, connectionId: 5 },
    ]);
    const event = h.events.at(-1);
    expect(event?.payload).toEqual({
      connection_id: "5",
      api_key_id: "12",
      level: "ask",
    });
    expect(Object.keys(event?.payload ?? {}).sort()).toEqual([
      "api_key_id",
      "connection_id",
      "level",
    ]);
    expect(() => parseEvent(event)).not.toThrow();

    h.effectCalls.length = 0;
    h.completeCalls.length = 0;
    expect(
      await h.service.setApiKeyLevel({
        orgId: 1,
        namespaceId: 2,
        connection: "conn1",
        apiKeyPublicId: "kp2",
        level: null,
        requestPublicId: "req2",
        actorId: 7,
      }),
    ).toBe("read");
    expect(h.effectCalls).toEqual([
      { connectionId: 5, apiKeyId: 12, before: "ask", after: "read" },
    ]);
    expect(h.completeCalls).toEqual([]);
  });

  it("rejects unknown or foreign api keys and cross-namespace connections", async () => {
    const h = harness();
    await expect(
      h.service.setApiKeyLevel({
        orgId: 1,
        namespaceId: 2,
        connection: "conn1",
        apiKeyPublicId: "missing",
        level: "read",
        actorId: 7,
      }),
    ).rejects.toMatchObject({ status: 404, message: "api_key_not_found" });
    await expect(
      h.service.setDefault({
        orgId: 2,
        namespaceId: 2,
        connection: "conn1",
        actorId: 7,
        level: "read",
      }),
    ).rejects.toMatchObject({ status: 404, message: "database_connection_not_found" });
    await expect(
      h.service.list(1, 3, "conn1"),
    ).rejects.toMatchObject({ status: 404, message: "database_connection_not_found" });
  });

  it("does not call effects when a non-active connection keeps effective level none", async () => {
    const h = harness({ connection: { ...connection, status: "disabled" } });
    await h.service.setDefault({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      actorId: 7,
      level: "write",
    });
    expect(h.effectCalls).toEqual([]);
    expect(h.events.at(-1)?.payload).toEqual({
      connection_id: "5",
      api_key_id: null,
      level: "write",
    });
  });
});

describe("namespace database grant routes", () => {
  function routeHarness(pluginEnabled = true) {
    const h = harness();
    const authorized: string[] = [];
    const gateCalls: string[] = [];
    const gate: NamespacePluginGate = {
      isEnabled: async () => pluginEnabled,
      isAnyEnabled: async () => pluginEnabled,
      requireEnabled: async (namespaceId, key) => {
        gateCalls.push(`${namespaceId}:${key}`);
        if (!pluginEnabled) {
          throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
        }
      },
    };
    const app = createServer({
      service: "database-grants-test",
      host: "127.0.0.1",
      port: 0,
      env: "test",
      logLevel: "silent",
    });
    registerDatabaseRoutes(app, {
      connections: { getByPublicId: h.lookup.getByPublicId } as unknown as DatabaseConnectionService,
      grants: h.service,
      authenticator: {
        authenticate: async () => {},
        principalOf: () => ({ kind: "user", userId: 7, orgId: 1 }),
      },
      spaces: {
        resolve: async (_orgId, publicIds) =>
          publicIds[0] === "ns1" ? [2] : publicIds[0] === "ns2" ? [3] : [],
        publicIds: async (_orgId, ids) => new Map(ids.map((id) => [id, `ns${id}`])),
      },
      authorizer: {
        require: async (input) => {
          authorized.push(`${input.action}:${input.resourceType}:${input.resourceId}:${input.namespaceId}`);
        },
      },
      gate,
    });
    return { ...h, app, authorized, gateCalls };
  }

  it("lists grants with space read and serves reads while the plugin is disabled", async () => {
    const h = routeHarness(false);
    await h.service.setDefault({
      orgId: 1,
      namespaceId: 2,
      connection: "conn1",
      actorId: 7,
      level: "read",
    });
    const response = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ default_level: "read", overrides: [] });
    expect(h.authorized).toContain("read:space:2:2");
    expect(h.gateCalls).toEqual([]);
  });

  it("writes defaults and api key overrides behind write and plugin gate", async () => {
    const h = routeHarness();
    const putDefault = await h.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/default",
      payload: { level: "read" },
    });
    expect(putDefault.statusCode).toBe(200);
    expect(putDefault.json()).toEqual({ default_level: "read" });
    expect(h.authorized).toContain("write:space:2:2");
    expect(h.gateCalls).toEqual(["2:source.database"]);

    const override = await h.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/api-keys/kp1",
      payload: { level: "ask", request: "req1" },
    });
    expect(override.statusCode).toBe(200);
    expect(override.json()).toEqual({ level: "ask" });
    expect(h.completeCalls).toEqual([
      { requestPublicId: "req1", apiKeyId: 11, connectionId: 5 },
    ]);

    const cleared = await h.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/api-keys/kp1",
      payload: { level: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toEqual({ level: "read" });

    const invalidDefault = await h.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/default",
      payload: { level: null },
    });
    expect(invalidDefault.statusCode).toBe(400);
    const invalidLevel = await h.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/api-keys/kp1",
      payload: { level: "admin" },
    });
    expect(invalidLevel.statusCode).toBe(400);

    const removed = await h.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/default",
      payload: { level: "none" },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ default_level: "none" });
  });

  it("returns stable errors for disabled plugins, foreign namespaces and unknown keys", async () => {
    const off = routeHarness(false);
    const blocked = await off.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/default",
      payload: { level: "read" },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ message: "plugin_disabled:source.database" });

    const h = routeHarness();
    const foreign = await h.app.inject({
      method: "GET",
      url: "/v3/namespaces/ns2/database/connections/conn1/grants",
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toMatchObject({ message: "database_connection_not_found" });

    const unknownKey = await h.app.inject({
      method: "PUT",
      url: "/v3/namespaces/ns1/database/connections/conn1/grants/api-keys/missing",
      payload: { level: "read" },
    });
    expect(unknownKey.statusCode).toBe(404);
    expect(unknownKey.json()).toMatchObject({ message: "api_key_not_found" });
  });
});

const url = process.env.TEST_DATABASE_URL;
const schema = `dbgrant_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("postgres database grant repository", () => {
  let db: Db;
  let repository: PostgresDatabaseGrantRepository;
  let orgId: number;
  let namespaceId: number;
  let connectionId: number;
  let apiKeyId: number;

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]?.id);
    const ns = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name) values (${createId()}, ${orgId}, 'Alpha') returning id
    `.execute(db);
    namespaceId = Number(ns.rows[0]?.id);
    const conn = await sql<{ id: string }>`
      insert into database_connections
        (public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name, allowed_tables, created_by)
      values (${createId()}, ${orgId}, ${namespaceId}, 'orders', 'postgres', 'SOURCE_ORDERS', 'public', '[]'::jsonb, 1)
      returning id
    `.execute(db);
    connectionId = Number(conn.rows[0]?.id);
    const key = await sql<{ id: string }>`
      insert into api_keys (public_id, org_id, name, key_prefix, key_hash)
      values (${createId()}, ${orgId}, 'agent', 'ke_v3_test', 'hash')
      returning id
    `.execute(db);
    apiKeyId = Number(key.rows[0]?.id);
    repository = new PostgresDatabaseGrantRepository(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  it("upserts and archives defaults and overrides per connection", async () => {
    const trx = db as unknown as Trx;
    await repository.upsertDefault(trx, {
      orgId,
      namespaceId,
      connectionId,
      level: "read",
      actorId: 1,
    });
    await repository.upsertDefault(trx, {
      orgId,
      namespaceId,
      connectionId,
      level: "write",
      actorId: 1,
    });
    await repository.upsertOverride(trx, {
      orgId,
      namespaceId,
      connectionId,
      apiKeyId,
      level: "ask",
      actorId: 1,
    });
    let rows = await repository.listActiveByConnection(orgId, namespaceId, connectionId);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.apiKeyId === null)?.level).toBe("write");
    expect(rows.find((row) => row.apiKeyId === apiKeyId)?.level).toBe("ask");

    await repository.upsertOverride(trx, {
      orgId,
      namespaceId,
      connectionId,
      apiKeyId,
      level: "none",
      actorId: 1,
    });
    rows = await repository.listActiveByConnection(orgId, namespaceId, connectionId);
    expect(rows.find((row) => row.apiKeyId === apiKeyId)?.level).toBe("none");

    await repository.removeDefault(trx, { orgId, namespaceId, connectionId });
    await repository.removeOverride(trx, { orgId, namespaceId, connectionId, apiKeyId });
    expect(await repository.listActiveByConnection(orgId, namespaceId, connectionId)).toEqual([]);
  });
});
