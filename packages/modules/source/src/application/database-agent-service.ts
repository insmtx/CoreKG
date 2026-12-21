import { AppError } from "@corekg/framework";
import type { DatabaseConnection, DatabaseDriver } from "../domain/connection.js";
import type { DatabaseGrantLevel } from "../domain/database-grant.js";
import type { DatabaseColumnInfo, DatabaseSchemaPage } from "./connection-ports.js";
import type { DatabaseConnectionService } from "./connection-service.js";
import type { DatabaseExecutionService } from "./database-execution-service.js";
import type { DatabaseGrantService } from "./database-grant-service.js";
import type {
  DatabaseEnqueueResult,
  DatabaseRequestService,
  DatabaseRequestStatusResult,
} from "./database-request-service.js";
import type { NamespaceAccess, NamespacePrincipal } from "./namespace-access.js";

const ACCESS_DENIED = (): AppError =>
  new AppError("database_access_denied", 403, "database_access_denied");
const API_KEY_REQUIRED = (): AppError =>
  new AppError("permission_denied", 403, "api_key_required");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export type DatabaseAgentLevel = Exclude<DatabaseGrantLevel, "none">;

export interface DatabaseAgentConnection {
  id: string;
  name: string;
  namespace_id: string;
  kind: DatabaseDriver;
  parameter: string;
  access: DatabaseAgentLevel;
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

export interface DatabaseAgentAccessRequestInput {
  namespaceId: number;
  reason: string;
  sql?: string;
  params?: unknown[];
}

export interface DatabaseAgentQueryResult {
  columns: string[];
  rows: (string | null)[][];
  truncated: boolean;
  row_count: number;
  elapsed_ms: number;
  record_id: string;
  affected?: number;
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

interface AccessibleConnection {
  connection: DatabaseConnection;
  level: DatabaseAgentLevel;
}

export interface DatabaseAgentServiceDeps {
  connections: Pick<DatabaseConnectionService, "list">;
  grants: Pick<DatabaseGrantService, "effectiveLevelForConnection">;
  execution: Pick<
    DatabaseExecutionService,
    "describeTables" | "describeColumns" | "query" | "execute"
  >;
  requests: Pick<
    DatabaseRequestService,
    "enqueueExecute" | "enqueueAccess" | "status" | "namespaceOfApiKeyRequest"
  >;
  namespaceAccess: NamespaceAccess;
  namespacePublicIds: (orgId: number, namespaceIds: number[]) => Promise<Map<number, string>>;
}

export class DatabaseAgentService {
  constructor(private readonly deps: DatabaseAgentServiceDeps) {}

  async resolveConnection(
    actor: NamespacePrincipal,
    input: { namespaceId?: number; connection: string },
  ): Promise<{ connection: DatabaseConnection; level: DatabaseAgentLevel }> {
    const candidates = await this.accessibleConnections(actor, input.namespaceId);
    const byPublicId = candidates.find(
      (entry) => entry.connection.publicId === input.connection,
    );
    if (byPublicId !== undefined) {
      return byPublicId;
    }
    const byName = candidates.filter((entry) => entry.connection.name === input.connection);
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
    const namespaceIds = [...new Set(entries.map((entry) => entry.connection.namespaceId))];
    const publicIds = await this.deps.namespacePublicIds(actor.orgId, namespaceIds);
    return entries.flatMap((entry) => {
      const publicId = publicIds.get(entry.connection.namespaceId);
      if (publicId === undefined) {
        return [];
      }
      return [
        {
          id: entry.connection.publicId,
          name: entry.connection.name,
          namespace_id: publicId,
          kind: entry.connection.driver,
          parameter: parameterOf(entry.connection.driver),
          access: entry.level,
        },
      ];
    });
  }

  async describe(
    actor: NamespacePrincipal,
    input: DatabaseAgentDescribeInput,
  ): Promise<DatabaseAgentDescribeResult> {
    const resolved = await this.resolveConnection(actor, input);
    this.requireReadable(resolved.level);
    const executionActor = this.executionActor(actor, resolved.connection.namespaceId);
    if (input.table !== undefined) {
      if (input.table.trim() === "") {
        throw INVALID("invalid_request");
      }
      const columns: DatabaseColumnInfo[] = await this.deps.execution.describeColumns(
        executionActor,
        resolved.connection.publicId,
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
      resolved.connection.publicId,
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
    const resolved = await this.resolveConnection(actor, input);
    this.requireReadable(resolved.level);
    const result = await this.deps.execution.query(
      this.executionActor(actor, resolved.connection.namespaceId),
      resolved.connection.publicId,
      input.sql,
      input.params,
    );
    return {
      columns: result.columns,
      rows: result.rows,
      truncated: result.truncated,
      row_count: result.rowCount,
      elapsed_ms: result.elapsedMs,
      record_id: result.recordId,
    };
  }

  async execute(
    actor: NamespacePrincipal,
    input: DatabaseAgentSqlInput,
  ): Promise<DatabaseAgentQueryResult | DatabaseEnqueueResult> {
    const resolved = await this.resolveConnection(actor, input);
    if (resolved.level === "read") {
      throw ACCESS_DENIED();
    }
    const executionActor = this.executionActor(actor, resolved.connection.namespaceId);
    if (resolved.level === "ask") {
      return this.deps.requests.enqueueExecute(
        {
          orgId: actor.orgId,
          namespaceId: resolved.connection.namespaceId,
          apiKeyId: this.apiKeyIdOf(actor),
          userId: actor.userId,
        },
        resolved.connection.publicId,
        input.sql,
        input.params,
      );
    }
    const result = await this.deps.execution.execute(
      executionActor,
      resolved.connection.publicId,
      input.sql,
      input.params,
    );
    return {
      columns: result.columns,
      rows: result.rows,
      truncated: result.truncated,
      row_count: result.rowCount,
      elapsed_ms: result.elapsedMs,
      affected: result.affected ?? 0,
      record_id: result.recordId,
    };
  }

  async requestAccess(
    actor: NamespacePrincipal,
    input: DatabaseAgentAccessRequestInput,
  ): Promise<DatabaseEnqueueResult> {
    const apiKeyId = this.apiKeyIdOf(actor);
    await this.deps.namespaceAccess.requireRead(actor, input.namespaceId);
    return this.deps.requests.enqueueAccess(
      { orgId: actor.orgId, apiKeyId, userId: actor.userId },
      {
        namespaceId: input.namespaceId,
        reason: input.reason,
        ...(input.sql === undefined ? {} : { sql: input.sql }),
        ...(input.params === undefined ? {} : { params: input.params }),
      },
    );
  }

  async requestStatus(
    actor: NamespacePrincipal,
    requestPublicId: string,
  ): Promise<DatabaseRequestStatusResult> {
    return this.deps.requests.status(
      { orgId: actor.orgId, apiKeyId: this.apiKeyIdOf(actor) },
      requestPublicId,
    );
  }

  async requestNamespaceId(
    actor: NamespacePrincipal,
    requestPublicId: string,
  ): Promise<number | undefined> {
    return this.deps.requests.namespaceOfApiKeyRequest(
      actor.orgId,
      this.apiKeyIdOf(actor),
      requestPublicId,
    );
  }

  private async accessibleConnections(
    actor: NamespacePrincipal,
    namespaceId: number | undefined,
  ): Promise<AccessibleConnection[]> {
    const apiKeyId = this.apiKeyIdOf(actor);
    let namespaceIds: number[];
    if (namespaceId !== undefined) {
      await this.deps.namespaceAccess.requireRead(actor, namespaceId);
      namespaceIds = [namespaceId];
    } else {
      namespaceIds = await this.deps.namespaceAccess.listReadableNamespaceIds(actor);
    }
    const entries: AccessibleConnection[] = [];
    for (const id of namespaceIds) {
      const connections = await this.deps.connections.list(actor.orgId, id);
      for (const connection of connections) {
        if (connection.status !== "active") {
          continue;
        }
        const level = await this.deps.grants.effectiveLevelForConnection(connection, apiKeyId);
        if (level !== "none") {
          entries.push({ connection, level });
        }
      }
    }
    return entries;
  }

  private requireReadable(level: DatabaseAgentLevel): void {
    if (level !== "read" && level !== "ask" && level !== "write") {
      throw ACCESS_DENIED();
    }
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
