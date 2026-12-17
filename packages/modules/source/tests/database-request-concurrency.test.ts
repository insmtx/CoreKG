import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AppError,
  createDb,
  createId,
  destroyDb,
  runMigrations,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import { DatabaseGrantService } from "../src/application/database-grant-service.js";
import type {
  ApiKeyDirectory,
  ApiKeyDirectoryEntry,
} from "../src/application/database-grant-ports.js";
import type { DatabaseExecutionService } from "../src/application/database-execution-service.js";
import { DatabaseRequestGrantEffects } from "../src/application/database-request-effects.js";
import { DatabaseRequestService } from "../src/application/database-request-service.js";
import type { NamespaceAccess } from "../src/application/namespace-access.js";
import type { Trx } from "../src/application/ports.js";
import type { DatabaseConnection } from "../src/domain/connection.js";
import { PostgresDatabaseConnectionCleanupRepository } from "../src/infrastructure/postgres-database-cleanup.repository.js";
import { PostgresDatabaseGrantRepository } from "../src/infrastructure/postgres-database-grant.repository.js";
import { PostgresDatabaseRequestRepository } from "../src/infrastructure/postgres-database-request.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `dbreq_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("postgres database request approval workflow", () => {
  let db: Db;
  let orgId: number;
  let namespaceId: number;
  let connectionId: number;
  let apiKeyId: number;
  let connection: DatabaseConnection;
  let apiKey: ApiKeyDirectoryEntry;
  let requestRepository: PostgresDatabaseRequestRepository;
  let cleanupRepository: PostgresDatabaseConnectionCleanupRepository;
  let grants: DatabaseGrantService;
  let service: DatabaseRequestService;

  const events: EventEnvelope[] = [];
  const outbox: OutboxWriter = {
    async append(_trx, event) {
      events.push(event);
    },
  };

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
    const conn = await sql<{
      id: string;
      public_id: string;
      created_at: Date;
      updated_at: Date;
    }>`
      insert into database_connections
        (public_id, org_id, namespace_id, name, driver, dsn_ref, schema_name, allowed_tables, created_by)
      values (${createId()}, ${orgId}, ${namespaceId}, 'orders', 'postgres', 'SOURCE_ORDERS', 'public', '[]'::jsonb, 1)
      returning id, public_id, created_at, updated_at
    `.execute(db);
    connectionId = Number(conn.rows[0]!.id);
    connection = {
      id: connectionId,
      publicId: conn.rows[0]!.public_id,
      orgId,
      namespaceId,
      name: "orders",
      driver: "postgres",
      dsnRef: "SOURCE_ORDERS",
      schemaName: "public",
      allowedTables: [],
      status: "active",
      lastTestOk: null,
      lastTestedAt: null,
      createdBy: 1,
      createdAt: conn.rows[0]!.created_at,
      updatedAt: conn.rows[0]!.updated_at,
    };
    const key = await sql<{ id: string; public_id: string }>`
      insert into api_keys (public_id, org_id, name, key_prefix, key_hash)
      values (${createId()}, ${orgId}, 'agent', 'ke_v3_test', 'hash')
      returning id, public_id
    `.execute(db);
    apiKeyId = Number(key.rows[0]!.id);
    apiKey = { id: apiKeyId, publicId: key.rows[0]!.public_id, name: "agent" };

    requestRepository = new PostgresDatabaseRequestRepository(db);
    cleanupRepository = new PostgresDatabaseConnectionCleanupRepository();
    const connections = {
      async getByPublicId(org: number, namespace: number, publicId: string) {
        if (
          org !== orgId ||
          namespace !== namespaceId ||
          publicId !== connection.publicId ||
          connection.status !== "active"
        ) {
          throw new AppError("database_connection_not_found", 404, "database_connection_not_found");
        }
        return connection;
      },
      async getById(org: number, namespace: number, id: number) {
        if (
          org !== orgId ||
          namespace !== namespaceId ||
          id !== connection.id ||
          connection.status !== "active"
        ) {
          throw new AppError("database_connection_not_found", 404, "database_connection_not_found");
        }
        return connection;
      },
      async list(org: number, namespace: number) {
        return org === orgId && namespace === namespaceId && connection.status === "active"
          ? [connection]
          : [];
      },
    };
    const apiKeys: ApiKeyDirectory = {
      async resolve(org, publicIds) {
        if (org !== orgId) {
          return new Map();
        }
        const wanted = new Set(publicIds);
        return new Map(
          wanted.has(apiKey.publicId) ? [[apiKey.publicId, apiKey]] : [],
        );
      },
      async list(org) {
        return org === orgId ? [apiKey] : [];
      },
    };
    const effects = new DatabaseRequestGrantEffects(requestRepository);
    grants = new DatabaseGrantService({
      db,
      repository: new PostgresDatabaseGrantRepository(db),
      connections,
      apiKeys,
      effects,
      outbox,
    });
    const execution = {
      async query() {
        throw new Error("query must not run in concurrency test");
      },
      async execute() {
        throw new Error("execute must not run in concurrency test");
      },
    } as unknown as DatabaseExecutionService;
    const namespaceAccess: NamespaceAccess = {
      async requireRead(_principal, namespace) {
        if (namespace !== namespaceId) {
          throw new AppError("permission_denied", 403, "permission_denied");
        }
      },
      async listReadableNamespaceIds() {
        return [namespaceId];
      },
    };
    service = new DatabaseRequestService({
      db,
      repository: requestRepository,
      connections,
      grants,
      execution,
      connector: {
        async targetFingerprint() {
          return "hash-orders";
        },
        validateReadonlyQuery(sqlText: string) {
          if (!/^(select|with)\b/i.test(sqlText.trim())) {
            throw new AppError("read_only_statement", 400, "read_only_statement");
          }
        },
      },
      namespaceAccess,
      outbox,
    });
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  it("lets only one concurrent resolve claim a pending request", async () => {
    await grants.setApiKeyLevel({
      orgId,
      namespaceId,
      connection: connection.publicId,
      apiKeyPublicId: apiKey.publicId,
      level: "ask",
      actorId: 7,
    });
    const queued = await service.enqueueExecute(
      { orgId, namespaceId, apiKeyId },
      connection.publicId,
      "update orders set amount = 1",
      [1],
    );
    expect(queued.status).toBe("pending");
    const requestId = queued.request!;
    const actor = { orgId, namespaceId, actorId: 7 };
    const settled = await Promise.allSettled([
      service.resolve(actor, requestId, { decision: "deny" }),
      service.resolve(actor, requestId, { decision: "deny" }),
    ]);
    const fulfilled = settled.filter((entry) => entry.status === "fulfilled");
    const rejected = settled.filter((entry) => entry.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(fulfilled[0]!.status === "fulfilled" && fulfilled[0]!.value.status).toBe("denied");
    const reason = rejected[0]!.status === "rejected" ? rejected[0]!.reason : undefined;
    expect(reason).toBeInstanceOf(AppError);
    expect(reason).toMatchObject({ status: 409, message: "database_request_conflict" });

    const rows = await sql<{ status: string }>`
      select status from database_query_requests where public_id = ${requestId}
    `.execute(db);
    expect(rows.rows).toEqual([{ status: "denied" }]);

    const first = await service.status({ orgId, apiKeyId }, requestId);
    expect(first).toEqual({ status: "denied", request: requestId });
    const second = await service.status({ orgId, apiKeyId }, requestId);
    expect(second).toEqual({ status: "unavailable", request: requestId });
  });

  it("consumes an answer atomically across concurrent status calls", async () => {
    const queued = await service.enqueueAccess(
      { orgId, apiKeyId },
      { namespaceId, reason: "concurrent consume" },
    );
    expect(queued.status).toBe("pending");
    const requestId = queued.request!;
    const resolved = await service.resolve(
      { orgId, namespaceId, actorId: 7 },
      requestId,
      { decision: "deny" },
    );
    expect(resolved.status).toBe("denied");
    const statuses = await Promise.all([
      service.status({ orgId, apiKeyId }, requestId),
      service.status({ orgId, apiKeyId }, requestId),
    ]);
    const returned = statuses.map((entry) => entry.status).sort();
    expect(returned).toEqual(["denied", "unavailable"]);
    expect(await service.status({ orgId, apiKeyId }, requestId)).toEqual({
      status: "unavailable",
      request: requestId,
    });
  });

  it("marks stale executing requests unknown and completes manual access grants", async () => {
    const queued = await service.enqueueExecute(
      { orgId, namespaceId, apiKeyId },
      connection.publicId,
      "update orders set amount = 2",
    );
    expect(queued.status).toBe("pending");
    const requestId = queued.request!;
    await sql`
      update database_query_requests
      set status = 'executing', expires_at = now() - interval '1 second'
      where public_id = ${requestId}
    `.execute(db);
    expect(await service.status({ orgId, apiKeyId }, requestId)).toEqual({
      status: "unknown",
      request: requestId,
      retry: false,
    });
    expect(await service.status({ orgId, apiKeyId }, requestId)).toEqual({
      status: "unavailable",
      request: requestId,
    });

    const access = await service.enqueueAccess(
      { orgId, apiKeyId },
      { namespaceId, reason: "manual access" },
    );
    expect(access.status).toBe("pending");
    const accessId = access.request!;
    const level = await grants.setApiKeyLevel({
      orgId,
      namespaceId,
      connection: connection.publicId,
      apiKeyPublicId: apiKey.publicId,
      level: "read",
      requestPublicId: accessId,
      actorId: 7,
    });
    expect(level).toBe("read");
    const answer = await service.status({ orgId, apiKeyId }, accessId);
    expect(answer).toEqual({
      status: "granted",
      request: accessId,
      connection: { id: connection.publicId, name: connection.name },
    });
  });

  it("cleans grants, requests, saved queries and records for a connection", async () => {
    const trx = db as unknown as Trx;
    const grantPublicId = createId();
    await sql`
      insert into database_connection_grants
        (public_id, org_id, namespace_id, connection_id, api_key_id, level, status, created_by)
      values (${grantPublicId}, ${orgId}, ${namespaceId}, ${connectionId}, null, 'read', 'active', 1)
    `.execute(trx);
    const pending = await requestRepository.insert(trx, {
      publicId: createId(),
      orgId,
      namespaceId,
      connectionId,
      apiKeyId,
      requestKind: "execute",
      action: "execute",
      reason: "",
      sql: "update orders set amount = 1",
      params: [],
      paramsText: "[]",
      targetHash: "hash-orders",
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      now: new Date(),
    });
    expect(pending).toBeDefined();
    const savedPublicId = createId();
    await sql`
      insert into database_saved_queries
        (public_id, org_id, namespace_id, connection_id, created_by, sql, sql_sha256, status)
      values (${savedPublicId}, ${orgId}, ${namespaceId}, ${connectionId}, 1, 'select 1', ${"a".repeat(64)}, 'active')
    `.execute(trx);
    const recordPublicId = createId();
    await sql`
      insert into database_query_records
        (public_id, org_id, namespace_id, connection_id, principal_kind, principal_id,
         action, sql, sql_complete, parameterized, sql_sha256, success, error_code,
         row_count, elapsed_ms, truncated, target_hash, result, status)
      values
        (${recordPublicId}, ${orgId}, ${namespaceId}, ${connectionId}, 'api_key', ${apiKeyId},
         'query', 'select 1', true, false, ${"b".repeat(64)}, true, null,
         1, 1, false, 'hash-orders', '{"columns":["id"],"rows":[["1"]],"truncated":false}'::jsonb, 'active')
    `.execute(trx);

    await db.transaction().execute(async (cleanupTrx) => {
      await cleanupRepository.cleanupConnection(cleanupTrx, connectionId);
    });

    const grants = await sql<{ status: string }>`
      select status from database_connection_grants where public_id = ${grantPublicId}
    `.execute(db);
    expect(grants.rows).toEqual([{ status: "archived" }]);
    const requests = await sql<{ status: string; answer: unknown; response_expires_at: Date | null }>`
      select status, answer, response_expires_at
      from database_query_requests where public_id = ${pending!.publicId}
    `.execute(db);
    expect(requests.rows).toEqual([
      { status: "unavailable", answer: null, response_expires_at: null },
    ]);
    const saved = await sql<{ status: string }>`
      select status from database_saved_queries where public_id = ${savedPublicId}
    `.execute(db);
    expect(saved.rows).toEqual([{ status: "archived" }]);
    const records = await sql<{ status: string; result: unknown }>`
      select status, result from database_query_records where public_id = ${recordPublicId}
    `.execute(db);
    expect(records.rows).toEqual([{ status: "archived", result: null }]);
  });
});
