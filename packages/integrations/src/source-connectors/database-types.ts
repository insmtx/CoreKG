export type DatabaseDriver = "postgres" | "mysql" | "mariadb" | "sqlite" | "clickhouse";

export interface DatabaseEngineTarget {
  driver: DatabaseDriver;
  dsn: string;
  schema: string;
  allowedTables: readonly string[];
}

export interface DatabaseQueryResult {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  rowCount: number;
  elapsedMs: number;
  affected?: number;
}

export interface DatabaseTableInfo {
  name: string;
}

export interface DatabaseColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
}

export interface DatabaseTestResult {
  version: string;
  tableCount: number;
  tablesTruncated: boolean;
  elapsedMs: number;
}

export interface DatabaseSchemaPage {
  items: DatabaseTableInfo[];
  truncated: boolean;
  offset: number;
}
