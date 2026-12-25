import { AppError } from "@corekg/framework";
import type { DatabaseConnection, DatabaseDriver } from "../domain/connection.js";
import type { DatabaseColumnInfo, DatabaseSchemaPage } from "./connection-ports.js";
import type { DatabaseConnectionService } from "./connection-service.js";
import type { DatabaseExecutionService } from "./database-execution-service.js";
import type { NamespaceAccess, NamespacePrincipal } from "./namespace-access.js";

const ACCESS_DENIED = (): AppError =>
  new AppError("database_access_denied", 403, "database_access_denied");
const API_KEY_REQUIRED = (): AppError =>
  new AppError("permission_denied", 403, "api_key_required");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export interface DatabaseAgentConnection {
  id: string;
  name: string;
  namespace_id: string;
  kind: DatabaseDriver;
  parameter: string;
}

export interface DatabaseAgentDescribeInput {
  namespaceId?: number;
  connection: string;
  table?: string;
  schema?: string;
  search?: string;
  offset?: number;
}

export interface DatabaseAgentSqlInput {
  namespaceId?: number;
  connection: string;
  sql: string;
  params?: unknown[];
}

export interface DatabaseAgentQueryResult {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  row_count: number;
  elapsed_ms: number;
}

export type DatabaseAgentDescribeResult =
  | { items: Array<{ name: string }>; truncated: boolean; offset: number }
  | {
      items: Array<{
        name: string;
        data_type: string;
        nullable: boolean;
        primary_key: boolean;
      }>;
    };

export interface DatabaseAgentServiceDeps {
  connections: Pick<DatabaseConnectionService, "list">;
  execution: Pick<DatabaseExecutionService, "describeTables" | "describeColumns" | "query">;
  namespaceAccess: NamespaceAccess;
  namespacePublicIds: (orgId: number, namespaceIds: number[]) => Promise<Map<number, string>>;
}

export class DatabaseAgentService {
  constructor(private readonly deps: DatabaseAgentServiceDeps) {}

  async resolveConnection(
    actor: NamespacePrincipal,
    input: { namespaceId?: number; connection: string },
  ): Promise<DatabaseConnection> {
    const candidates = await this.accessibleConnections(actor, input.namespaceId);
    const byPublicId = candidates.find(
      (connection) => connection.publicId === input.connection,
    );
    if (byPublicId !== undefined) {
      return byPublicId;
    }
    const byName = candidates.filter((connection) => connection.name === input.connection);
    if (byName.length !== 1) {
      throw ACCESS_DENIED();
    }
    return byName[0]!;
  }

  async listConnections(
    actor: NamespacePrincipal,
    namespaceId?: number,
  ): Promise<DatabaseAgentConnection[]> {
    const entries = await this.accessibleConnections(actor, namespaceId);
    const namespaceIds = [...new Set(entries.map((entry) => entry.namespaceId))];
    const publicIds = await this.deps.namespacePublicIds(actor.orgId, namespaceIds);
    return entries.flatMap((entry) => {
      const publicId = publicIds.get(entry.namespaceId);
      if (publicId === undefined) {
        return [];
      }
      return [
        {
          id: entry.publicId,
          name: entry.name,
          namespace_id: publicId,
          kind: entry.driver,
          parameter: parameterOf(entry.driver),
        },
      ];
    });
  }

  async describe(
    actor: NamespacePrincipal,
    input: DatabaseAgentDescribeInput,
  ): Promise<DatabaseAgentDescribeResult> {
    const connection = await this.resolveConnection(actor, input);
    const executionActor = this.executionActor(actor, connection.namespaceId);
    if (input.table !== undefined) {
      if (input.table.trim() === "") {
        throw INVALID("invalid_request");
      }
      const columns: DatabaseColumnInfo[] = await this.deps.execution.describeColumns(
        executionActor,
        connection.publicId,
        input.table,
      );
      return {
        items: columns.map((column) => ({
          name: column.name,
          data_type: column.dataType,
          nullable: column.nullable,
          primary_key: column.primaryKey,
        })),
      };
    }
    const page: DatabaseSchemaPage = await this.deps.execution.describeTables(
      executionActor,
      connection.publicId,
      {
        ...(input.search === undefined ? {} : { search: input.search }),
        ...(input.offset === undefined ? {} : { offset: input.offset }),
      },
    );
    return {
      items: page.items.map((item) => ({ name: item.name })),
      truncated: page.truncated,
      offset: page.offset,
    };
  }

  async query(
    actor: NamespacePrincipal,
    input: DatabaseAgentSqlInput,
  ): Promise<DatabaseAgentQueryResult> {
    const connection = await this.resolveConnection(actor, input);
    const result = await this.deps.execution.query(
      this.executionActor(actor, connection.namespaceId),
      connection.publicId,
      input.sql,
      input.params,
    );
    return {
      columns: result.columns,
      rows: result.rows,
      truncated: result.truncated,
      row_count: result.rowCount,
      elapsed_ms: result.elapsedMs,
    };
  }

  private async accessibleConnections(
    actor: NamespacePrincipal,
    namespaceId: number | undefined,
  ): Promise<DatabaseConnection[]> {
    let namespaceIds: number[];
    if (namespaceId !== undefined) {
      await this.deps.namespaceAccess.requireRead(actor, namespaceId);
      namespaceIds = [namespaceId];
    } else {
      namespaceIds = await this.deps.namespaceAccess.listReadableNamespaceIds(actor);
    }
    const entries: DatabaseConnection[] = [];
    for (const id of namespaceIds) {
      const connections = await this.deps.connections.list(actor.orgId, id);
      for (const connection of connections) {
        if (connection.status === "active") {
          entries.push(connection);
        }
      }
    }
    return entries;
  }

  private apiKeyIdOf(actor: NamespacePrincipal): number {
    if (actor.kind !== "api_key" || actor.apiKeyId === undefined) {
      throw API_KEY_REQUIRED();
    }
    return actor.apiKeyId;
  }

  private executionActor(actor: NamespacePrincipal, namespaceId: number) {
    return {
      orgId: actor.orgId,
      namespaceId,
      principalKind: "api_key" as const,
      principalId: this.apiKeyIdOf(actor),
      actorId: actor.userId,
    };
  }
}

function parameterOf(driver: DatabaseDriver): string {
  return driver === "postgres" ? "$1" : "?";
}
