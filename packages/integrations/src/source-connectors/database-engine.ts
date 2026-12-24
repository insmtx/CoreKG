import { createHash } from "node:crypto";
import { databaseDriverAdapter } from "./database-drivers.js";
import { assertSingleSqlStatement, validateDatabaseQuery } from "./database-query.js";
import type {
  DatabaseColumnInfo,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTestResult,
} from "./database-types.js";

export type {
  DatabaseColumnInfo,
  DatabaseDriver,
  DatabaseEngineTarget,
  DatabaseQueryResult,
  DatabaseSchemaPage,
  DatabaseTableInfo,
  DatabaseTestResult,
} from "./database-types.js";

/** Stable hash of non-secret connection target parts. */
export async function databaseTargetFingerprint(
  target: DatabaseEngineTarget,
): Promise<string> {
  const material = databaseDriverAdapter(target.driver).fingerprintMaterial(target);
  return createHash("sha256").update(material).digest("hex");
}

function readonlyWhitelist(target: DatabaseEngineTarget): readonly string[] | null {
  return target.allowedTables.length === 0 ? null : target.allowedTables;
}

export async function runDatabaseQuery(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
  limits?: { maxRows: number; maxBytes: number },
): Promise<DatabaseQueryResult> {
  const adapter = databaseDriverAdapter(target.driver);
  if (adapter.selfValidatesSql !== true) {
    validateDatabaseQuery(input.sql, readonlyWhitelist(target));
  }
  return adapter.runQuery(target, input, limits);
}

export async function runDatabaseExecute(
  target: DatabaseEngineTarget,
  input: { sql: string; params?: unknown },
): Promise<DatabaseQueryResult> {
  const adapter = databaseDriverAdapter(target.driver);
  if (adapter.selfValidatesSql !== true) {
    assertSingleSqlStatement(input.sql);
  }
  return adapter.runExecute(target, input);
}

export async function describeDatabaseTables(
  target: DatabaseEngineTarget,
  opts: { search?: string; offset?: number } = {},
): Promise<DatabaseSchemaPage> {
  return databaseDriverAdapter(target.driver).describeTables(target, opts);
}

export async function describeDatabaseColumns(
  target: DatabaseEngineTarget,
  table: string,
): Promise<DatabaseColumnInfo[]> {
  return databaseDriverAdapter(target.driver).describeColumns(target, table);
}

export async function readDatabaseTableRows(
  target: DatabaseEngineTarget,
  table: string,
  offset: number,
  limit: number,
): Promise<{ columns: string[]; rows: (string | null)[][] }> {
  return databaseDriverAdapter(target.driver).readRows(target, table, offset, limit);
}

export async function testDatabaseEngine(
  target: DatabaseEngineTarget,
): Promise<DatabaseTestResult> {
  return databaseDriverAdapter(target.driver).test(target);
}
