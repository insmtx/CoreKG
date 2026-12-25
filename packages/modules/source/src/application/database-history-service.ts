import { createHash } from "node:crypto";
import {
  AppError,
  createId,
  withTransaction,
  type Db,
} from "@corekg/framework";
import type { DatabaseConnection } from "../domain/connection.js";
import type { DatabaseConnector } from "./connection-ports.js";
import { databaseConnectorConfig } from "./connection-service.js";
import type {
  DatabaseHistoryRepository,
  DatabaseRecordInput,
  DatabaseRecordRow,
  DatabaseRecordSummary,
  DatabaseSavedQuery,
} from "./database-history-ports.js";
import type { Trx } from "./ports.js";

const MAX_SQL_CHARS = 2048;
const RECORD_KEEP = 100;
const SNAPSHOT_KEEP = 12;
const MAX_SAVED_SQL_BYTES = 131072;

export interface DatabaseConnectionLookup {
  resolveAuthorizedByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection>;
  resolveAuthorizedById(
    orgId: number,
    namespaceId: number,
    id: number,
  ): Promise<DatabaseConnection>;
}

export interface DatabaseHistoryRecordView extends DatabaseRecordSummary {
  connectionPublicId: string;
}

const RECORD_NOT_FOUND = (): AppError =>
  new AppError("database_record_not_found", 404, "database_record_not_found");
const INVALID = (message: string): AppError =>
  new AppError("invalid_argument", 400, message);

export class DatabaseHistoryService {
  constructor(
    private readonly deps: {
      db: Db;
      repository: DatabaseHistoryRepository;
      connections: DatabaseConnectionLookup;
      connector: DatabaseConnector;
    },
  ) {}

  async record(input: DatabaseRecordInput, trx?: Trx): Promise<string> {
    const chars = Array.from(input.sql);
    const sqlComplete = chars.length <= MAX_SQL_CHARS;
    const sql = sqlComplete ? input.sql : chars.slice(0, MAX_SQL_CHARS).join("");
    const stored = {
      ...input,
      publicId: createId(),
      sql,
      sqlComplete,
      sqlSha256: createHash("sha256").update(input.sql).digest("hex"),
    };
    const run = async (tx: Trx): Promise<string> => {
      const row = await this.deps.repository.insertRecord(tx, stored);
      await this.deps.repository.trimRecords(tx, input.connectionId, RECORD_KEEP);
      await this.deps.repository.trimSnapshots(tx, input.connectionId, SNAPSHOT_KEEP);
      return row.publicId;
    };
    return trx === undefined ? withTransaction(this.deps.db, run) : run(trx);
  }

  async list(
    orgId: number,
    namespaceId: number,
    connectionPublicId: string,
    limit = 50,
  ): Promise<DatabaseHistoryRecordView[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw INVALID("limit_must_be_1_to_100");
    }
    const connection = await this.deps.connections.resolveAuthorizedByPublicId(
      orgId,
      namespaceId,
      connectionPublicId,
    );
    const targetHash = await this.deps.connector.targetFingerprint(
      databaseConnectorConfig(connection),
    );
    const rows = await this.deps.repository.listRecords(
      orgId,
      namespaceId,
      connection.id,
      targetHash,
      limit,
    );
    return rows.map((row) => ({ ...row, connectionPublicId: connection.publicId }));
  }

  async readSnapshot(
    orgId: number,
    namespaceId: number,
    recordPublicId: string,
  ): Promise<{ record: DatabaseRecordRow; connectionPublicId: string }> {
    const record = await this.deps.repository.findRecordByPublicId(
      orgId,
      namespaceId,
      recordPublicId,
    );
    if (record === undefined || record.status !== "active" || record.result === null) {
      throw RECORD_NOT_FOUND();
    }
    let connection: DatabaseConnection;
    try {
      connection = await this.deps.connections.resolveAuthorizedById(
        orgId,
        namespaceId,
        record.connectionId,
      );
    } catch (error) {
      if (error instanceof AppError) {
        throw RECORD_NOT_FOUND();
      }
      throw error;
    }
    if (connection.status !== "active") {
      throw RECORD_NOT_FOUND();
    }
    const targetHash = await this.deps.connector.targetFingerprint(
      databaseConnectorConfig(connection),
    );
    if (targetHash !== record.targetHash) {
      throw RECORD_NOT_FOUND();
    }
    return { record, connectionPublicId: connection.publicId };
  }

  async saveQuery(
    orgId: number,
    namespaceId: number,
    connectionPublicId: string,
    actorId: number,
    sql: string,
  ): Promise<DatabaseSavedQuery> {
    const trimmed = sql.trim();
    if (trimmed === "" || Buffer.byteLength(sql, "utf8") > MAX_SAVED_SQL_BYTES) {
      throw INVALID("invalid_request");
    }
    const connection = await this.deps.connections.resolveAuthorizedByPublicId(
      orgId,
      namespaceId,
      connectionPublicId,
    );
    return withTransaction(this.deps.db, (trx) =>
      this.deps.repository.insertSavedQuery(trx, {
        publicId: createId(),
        orgId,
        namespaceId,
        connectionId: connection.id,
        actorId,
        sql,
        sqlSha256: createHash("sha256").update(sql).digest("hex"),
      }),
    );
  }

  async listSaved(
    orgId: number,
    namespaceId: number,
    connectionPublicId: string,
  ): Promise<DatabaseSavedQuery[]> {
    const connection = await this.deps.connections.resolveAuthorizedByPublicId(
      orgId,
      namespaceId,
      connectionPublicId,
    );
    return this.deps.repository.listSavedQueries(orgId, namespaceId, connection.id);
  }

  async removeSaved(
    orgId: number,
    namespaceId: number,
    connectionPublicId: string,
    savedPublicId: string,
  ): Promise<void> {
    const connection = await this.deps.connections.resolveAuthorizedByPublicId(
      orgId,
      namespaceId,
      connectionPublicId,
    );
    await this.deps.repository.archiveSavedQuery(
      orgId,
      namespaceId,
      connection.id,
      savedPublicId,
    );
  }
}

