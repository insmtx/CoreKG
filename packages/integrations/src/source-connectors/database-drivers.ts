import {
  databaseDriverAdapter,
  registerDatabaseDriverAdapter,
  registeredDatabaseDriverAdapters,
} from "./database-driver.js";
import type { DatabaseDriverAdapter } from "./database-driver.js";
import { clickhouseDatabaseDriverAdapter } from "./database-clickhouse.js";
import {
  mariadbDatabaseDriverAdapter,
  mysqlDatabaseDriverAdapter,
} from "./database-mysql.js";
import { postgresDatabaseDriverAdapter } from "./database-pg.js";
import { sqliteDatabaseDriverAdapter } from "./database-sqlite.js";
import type { DatabaseDriver } from "./database-types.js";

const builtInAdapters: readonly DatabaseDriverAdapter[] = [
  postgresDatabaseDriverAdapter,
  mysqlDatabaseDriverAdapter,
  mariadbDatabaseDriverAdapter,
  sqliteDatabaseDriverAdapter,
  clickhouseDatabaseDriverAdapter,
];

for (const adapter of builtInAdapters) {
  registerDatabaseDriverAdapter(adapter);
}

/** Resolves a DSN to a registered driver by custom matcher or URL scheme. */
export function databaseDriverForDsn(dsn: string): DatabaseDriver | undefined {
  const adapters = registeredDatabaseDriverAdapters();
  for (const adapter of adapters) {
    if (adapter.matchesDsn?.(dsn) === true) {
      return adapter.driver;
    }
  }
  let scheme: string;
  try {
    scheme = new URL(dsn).protocol.slice(0, -1).toLowerCase();
  } catch {
    return undefined;
  }
  return adapters.find((adapter) => adapter.dsnSchemes.includes(scheme))?.driver;
}

export async function closeDatabaseDriverPools(): Promise<void> {
  await Promise.allSettled(
    registeredDatabaseDriverAdapters().map((adapter) => adapter.close()),
  );
}

export { databaseDriverAdapter };
