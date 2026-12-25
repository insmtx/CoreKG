import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError, createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { DatabaseConnectionService } from "../src/application/connection-service.js";
import type { DatabaseConnector } from "../src/application/connection-ports.js";
import { DatabaseExecutionService } from "../src/application/database-execution-service.js";
import { DatabaseHistoryService } from "../src/application/database-history-service.js";
import { PostgresDatabaseConnectionRepository } from "../src/infrastructure/postgres-connection.repository.js";
import { PostgresDatabaseHistoryRepository } from "../src/infrastructure/postgres-database-history.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `dbconn_auth_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("database connection authorization", () => {
  let db: Db;
  let repository: PostgresDatabaseConnectionRepository;
  let service: DatabaseConnectionService;
  let history: DatabaseHistoryService;
  let execution: DatabaseExecutionService;
  let orgId: number;
  let nsA: number;
  let nsB: number;
  let nsC: number;

  const connector: DatabaseConnector = {
    async testConnection() {
      return { version: "PostgreSQL 16", tableCount: 1, tablesTruncated: false, elapsedMs: 2 };
    },
    async targetFingerprint(config) {
      const value = config as { dsn_ref?: string; schema?: string };
      return `${value.dsn_ref ?? ""}|${value.schema ?? ""}`;
    },
    async suggestName() {
      return "suggested";
    },
    async listSchemaTables(_config, opts = {}) {
      return { items: [{ name: "orders" }], truncated: false, offset: opts.offset ?? 0 };
    },
    async describeTable() {
      return [{ name: "id", dataType: "integer", nullable: false, primaryKey: true }];
    },
    async readRows() {
      return { columns: ["id"], rows: [["1"]] };
    },
    async queryReadonly() {
      return {
        columns: ["id"],
        rows: [["1"]],
        truncated: false,
        rowCount: 1,
        elapsedMs: 2,
      };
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
      insert into organizations (public_id, name) values (${randomBytes(6).toString("hex")}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const makeNamespace = async (name: string): Promise<number> => {
      const row = await sql<{ id: string }>`
        insert into namespaces (public_id, org_id, name)
        values (${randomBytes(6).toString("hex")}, ${orgId}, ${name}) returning id
      `.execute(db);
      return Number(row.rows[0]!.id);
    };
    nsA = await makeNamespace("Alpha");
    nsB = await makeNamespace("Beta");
    nsC = await makeNamespace("Gamma");

    repository = new PostgresDatabaseConnectionRepository(db);
    service = new DatabaseConnectionService({ db, repository, connector });
    history = new DatabaseHistoryService({
      db,
      repository: new PostgresDatabaseHistoryRepository(db),
      connections: service,
      connector,
    });
    execution = new DatabaseExecutionService({
      db,
      connections: service,
      connector,
      history,
    });
  });

  afterAll(async () => {
    if (db !== undefined) await destroyDb(db);
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  const createConnection = (name = `orders-${randomBytes(4).toString("hex")}`) =>
    service.create({
      orgId,
      namespaceId: nsA,
      actorId: 1,
      values: {
        name,
        driver: "postgres",
        dsnRef: "SOURCE_ORDERS_DSN",
        schemaName: "public",
        allowedTables: [{ name: "orders", primaryKey: "id", columns: ["id"] }],
      },
    });

  const auditActions = async (connectionId: number): Promise<string[]> => {
    const rows = await sql<{ action: string }>`
      select action from audit_logs
      where resource_type = 'database_connection' and resource_id = ${connectionId}
      order by id
    `.execute(db);
    return rows.rows.map((row) => row.action);
  };

  it("creates an owner authorization together with the connection", async () => {
    const connection = await createConnection();
    const authorizations = await service.listAuthorizations(
      orgId,
      nsA,
      connection.publicId,
    );
    expect(authorizations).toHaveLength(1);
    expect(authorizations[0]).toMatchObject({
      orgId,
      namespaceId: nsA,
      connectionId: connection.id,
      status: "active",
    });
    expect(authorizations[0]!.publicId).not.toBe("");
    await expect(service.listAuthorizations(orgId, nsB, connection.publicId)).rejects.toMatchObject({
      status: 404,
      code: "database_connection_not_found",
    });
  });

  it("grants, disables, re-enables and revokes runtime access for another namespace with audit", async () => {
    const connection = await createConnection();
    const unauthorized = (): AppError =>
      expect.objectContaining({ status: 404, code: "database_connection_not_found" });

    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsB, connection.publicId),
    ).rejects.toMatchObject(unauthorized());
    await expect(
      service.listSchemaTables(orgId, nsB, connection.publicId),
    ).rejects.toMatchObject(unauthorized());
    await expect(
      service.queryReadonly({
        orgId,
        namespaceId: nsB,
        actorId: 7,
        publicId: connection.publicId,
        sql: "select 1",
      }),
    ).rejects.toMatchObject(unauthorized());
    expect(
      await service.resolveForSource({ orgId, namespaceId: nsB, publicId: connection.publicId }),
    ).toBeUndefined();
    expect(await service.listAuthorized(orgId, nsB)).toEqual([]);

    const granted = await service.grantAuthorization({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      targetNamespaceId: nsB,
      actorId: 2,
    });
    expect(granted).toMatchObject({ namespaceId: nsB, connectionId: connection.id, status: "active" });

    expect(
      (await service.resolveAuthorizedByPublicId(orgId, nsB, connection.publicId)).id,
    ).toBe(connection.id);
    expect(
      (await service.listSchemaTables(orgId, nsB, connection.publicId)).items,
    ).toEqual([{ name: "orders" }]);
    expect(
      (
        await service.queryReadonly({
          orgId,
          namespaceId: nsB,
          actorId: 7,
          publicId: connection.publicId,
          sql: "select 1",
        })
      ).rowCount,
    ).toBe(1);
    expect(
      await service.resolveForSource({ orgId, namespaceId: nsB, publicId: connection.publicId }),
    ).toMatchObject({ dsnRef: "SOURCE_ORDERS_DSN", schema: "public" });
    expect((await service.listAuthorized(orgId, nsB)).map((entry) => entry.id)).toContain(
      connection.id,
    );
    expect(await service.listAuthorized(orgId, nsC)).toEqual([]);
    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsC, connection.publicId),
    ).rejects.toMatchObject({ status: 404 });

    // History and saved queries are namespace-scoped but re-checked on every read.
    const saved = await history.saveQuery(
      orgId,
      nsB,
      connection.publicId,
      7,
      "select id from orders",
    );
    const actor = {
      orgId,
      namespaceId: nsB,
      principalKind: "api_key" as const,
      principalId: 11,
      actorId: 7,
    };
    await execution.query(actor, connection.publicId, "select * from orders");
    const records = await sql<{ public_id: string }>`
      select public_id from database_query_records
      where connection_id = ${connection.id} and namespace_id = ${nsB}
      order by id desc limit 1
    `.execute(db);
    const recordId = records.rows[0]!.public_id;
    expect((await history.list(orgId, nsB, connection.publicId)).length).toBeGreaterThan(0);
    expect((await history.readSnapshot(orgId, nsB, recordId)).connectionPublicId).toBe(
      connection.publicId,
    );
    expect((await history.listSaved(orgId, nsB, connection.publicId)).map((q) => q.publicId)).toEqual([
      saved.publicId,
    ]);

    const disabled = await service.setAuthorizationStatus({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      targetNamespaceId: nsB,
      status: "disabled",
      actorId: 2,
    });
    expect(disabled.status).toBe("disabled");
    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsB, connection.publicId),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      execution.query(actor, connection.publicId, "select 1"),
    ).rejects.toMatchObject({ status: 404, code: "database_connection_not_found" });
    await expect(history.list(orgId, nsB, connection.publicId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(history.readSnapshot(orgId, nsB, recordId)).rejects.toMatchObject({
      status: 404,
      code: "database_record_not_found",
    });
    await expect(history.listSaved(orgId, nsB, connection.publicId)).rejects.toMatchObject({
      status: 404,
    });

    const reactivated = await service.setAuthorizationStatus({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      targetNamespaceId: nsB,
      status: "active",
      actorId: 2,
    });
    expect(reactivated.status).toBe("active");
    expect((await history.readSnapshot(orgId, nsB, recordId)).record.publicId).toBe(recordId);

    const revoked = await service.revokeAuthorization({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      targetNamespaceId: nsB,
      actorId: 2,
    });
    expect(revoked.status).toBe("revoked");
    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsB, connection.publicId),
    ).rejects.toMatchObject({ status: 404 });
    await expect(history.listSaved(orgId, nsB, connection.publicId)).rejects.toMatchObject({
      status: 404,
    });

    const actions = await auditActions(connection.id);
    expect(actions).toContain("db.connection.authorization.granted");
    expect(actions).toContain("db.connection.authorization.disabled");
    expect(actions).toContain("db.connection.authorization.revoked");

    // Re-granting a revoked row reactivates the existing authorization.
    const regranted = await service.grantAuthorization({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      targetNamespaceId: nsB,
      actorId: 2,
    });
    expect(regranted.id).toBe(revoked.id);
    expect(regranted.status).toBe("active");
  });

  it("rejects runtime use when the connection itself is disabled", async () => {
    const connection = await createConnection();
    await repository.update(orgId, nsA, connection.id, { status: "disabled" });

    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsA, connection.publicId),
    ).rejects.toMatchObject({ status: 409, code: "database_connection_disabled" });
    await expect(
      service.queryReadonly({
        orgId,
        namespaceId: nsA,
        actorId: 1,
        publicId: connection.publicId,
        sql: "select 1",
      }),
    ).rejects.toMatchObject({ status: 409, code: "database_connection_disabled" });
    expect(
      await service.resolveForSource({ orgId, namespaceId: nsA, publicId: connection.publicId }),
    ).toBeUndefined();
    expect((await service.listAuthorized(orgId, nsA)).map((entry) => entry.id)).not.toContain(
      connection.id,
    );

    await repository.update(orgId, nsA, connection.id, { status: "active" });
    expect(
      (await service.resolveAuthorizedByPublicId(orgId, nsA, connection.publicId)).id,
    ).toBe(connection.id);
  });

  it("carries authorizations across identity rotation and audits it without credentials", async () => {
    const connection = await createConnection();
    await service.grantAuthorization({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      targetNamespaceId: nsB,
      actorId: 2,
    });

    const rotated = await service.update({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      actorId: 3,
      values: { schemaName: "app" },
    });
    expect(rotated.publicId).not.toBe(connection.publicId);

    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsA, connection.publicId),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsB, connection.publicId),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      (await service.resolveAuthorizedByPublicId(orgId, nsB, rotated.publicId)).id,
    ).toBe(rotated.id);

    const authorizations = await service.listAuthorizations(orgId, nsA, rotated.publicId);
    expect(
      authorizations.map((entry) => [entry.namespaceId, entry.status]).sort(),
    ).toEqual(
      [
        [nsA, "active"],
        [nsB, "active"],
      ].sort(),
    );
    const oldRows = await sql<{ count: string }>`
      select count(*) as count from database_connection_authorizations
      where connection_id = ${connection.id}
    `.execute(db);
    expect(Number(oldRows.rows[0]!.count)).toBe(0);

    const actions = await auditActions(rotated.id);
    expect(actions).toContain("db.connection.rotated");
    const audit = await sql<{ before: unknown; after: unknown }>`
      select "before", "after" from audit_logs
      where resource_type = 'database_connection' and resource_id = ${rotated.id}
        and action = 'db.connection.rotated'
    `.execute(db);
    expect(JSON.stringify(audit.rows)).not.toContain("SOURCE_ORDERS_DSN");
  });

  it("revokes all authorizations when the connection is soft-deleted", async () => {
    const connection = await createConnection();
    await service.grantAuthorization({
      orgId,
      namespaceId: nsA,
      publicId: connection.publicId,
      targetNamespaceId: nsB,
      actorId: 2,
    });
    await service.softDelete(orgId, nsA, connection.publicId);

    await expect(
      service.resolveAuthorizedByPublicId(orgId, nsB, connection.publicId),
    ).rejects.toMatchObject({ status: 404 });
    const rows = await sql<{ status: string }>`
      select status from database_connection_authorizations
      where connection_id = ${connection.id}
    `.execute(db);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every((row) => row.status === "revoked")).toBe(true);
  });
});
