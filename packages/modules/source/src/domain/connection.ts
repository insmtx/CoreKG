export const DATABASE_DRIVERS = ["postgres", "mysql", "mariadb", "clickhouse"] as const;
export type DatabaseDriver = (typeof DATABASE_DRIVERS)[number];

export const DATABASE_CONNECTION_STATUSES = ["active", "disabled", "deleted"] as const;
export type DatabaseConnectionStatus = (typeof DATABASE_CONNECTION_STATUSES)[number];

export const DATABASE_CONNECTION_AUTHORIZATION_STATUSES = [
  "active",
  "disabled",
  "revoked",
] as const;
export type DatabaseConnectionAuthorizationStatus =
  (typeof DATABASE_CONNECTION_AUTHORIZATION_STATUSES)[number];

export interface DatabaseConnectionAuthorization {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  connectionId: number;
  status: DatabaseConnectionAuthorizationStatus;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DatabaseTableSpec {
  name: string;
  primaryKey?: string;
  keyColumns?: string[];
  columns: string[];
  where?: string;
}

export interface DatabaseConnection {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  name: string;
  driver: DatabaseDriver;
  dsnRef: string;
  schemaName: string;
  allowedTables: DatabaseTableSpec[];
  status: DatabaseConnectionStatus;
  lastTestOk: boolean | null;
  lastTestedAt: Date | null;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Storage/connector shape: jsonb rows and Task 10 configs use snake_case keys. */
export interface DatabaseTableRow {
  name: string;
  primary_key?: string;
  key_columns?: string[];
  columns: string[];
  where?: string;
}

export function toTableRows(tables: readonly DatabaseTableSpec[]): DatabaseTableRow[] {
  return tables.map((table) => ({
    name: table.name,
    ...(table.primaryKey === undefined ? {} : { primary_key: table.primaryKey }),
    ...(table.keyColumns === undefined ? {} : { key_columns: table.keyColumns }),
    columns: table.columns,
    ...(table.where === undefined ? {} : { where: table.where }),
  }));
}
