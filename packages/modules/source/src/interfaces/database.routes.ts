import {
  AppError,
  allowAllPluginGate,
  type AppServer,
  type NamespacePluginGate,
} from "@corekg/framework";
import {
  databaseConnectionCreateSchema,
  databaseConnectionUpdateSchema,
  databaseGrantSetSchema,
} from "@corekg/contracts";
import type { AclAction } from "@corekg/shared";
import type { FastifyRequest } from "fastify";
import type {
  ConnectionTestResult,
  DatabaseConnectionService,
} from "../application/connection-service.js";
import type { DatabaseGrantService } from "../application/database-grant-service.js";
import { sourcePluginKey } from "../domain/source.js";
import { toTableRows, type DatabaseConnection, type DatabaseTableSpec } from "../domain/connection.js";
import type { AuthorizerLike, SourceAuthenticator, SpaceDirectoryLike } from "./source.routes.js";
import { limitOf, objectOf, offsetOf } from "./db-browser.routes.js";

export interface DatabaseRoutesDeps {
  connections: DatabaseConnectionService;
  grants?: DatabaseGrantService;
  authenticator: SourceAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  gate?: NamespacePluginGate;
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

/** snake_case DTO rows to the service's camelCase table specs. */
function tableSpecs(
  tables: { name: string; primary_key: string; columns: string[]; where?: string | undefined }[],
): DatabaseTableSpec[] {
  return tables.map((table) => ({
    name: table.name,
    primaryKey: table.primary_key,
    columns: table.columns,
    ...(table.where === undefined ? {} : { where: table.where }),
  }));
}

function connectionDto(connection: DatabaseConnection, namespacePublicId: string): Record<string, unknown> {
  return {
    id: connection.publicId,
    namespace_id: namespacePublicId,
    name: connection.name,
    driver: connection.driver,
    dsn_ref: connection.dsnRef,
    schema_name: connection.schemaName,
    allowed_tables: toTableRows(connection.allowedTables),
    status: connection.status,
    last_test_ok: connection.lastTestOk,
    last_tested_at: connection.lastTestedAt === null ? null : connection.lastTestedAt.toISOString(),
    created_at: connection.createdAt.toISOString(),
    updated_at: connection.updatedAt.toISOString(),
  };
}

function testDto(result: ConnectionTestResult): Record<string, unknown> {
  return {
    connection_status: result.connectionStatus,
    failure_reason: result.failureReason,
    version: result.version,
    table_count: result.tableCount,
    tables_truncated: result.tablesTruncated,
    elapsed_ms: result.elapsedMs,
  };
}

/**
 * Namespace-scoped database connection API. Reads (including `POST /query`)
 * only require space read; a disabled `source.database` plugin keeps reads and
 * readonly queries working while writes and connection tests return 409.
 */
export function registerDatabaseRoutes(app: AppServer, deps: DatabaseRoutesDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  /** auth -> resolve ns -> authorize -> (gate for write routes) */
  const guard = async (
    request: FastifyRequest,
    action: AclAction,
    gated: boolean,
  ): Promise<{ namespaceId: number; namespacePublicId: string }> => {
    const principal = principalOf(request);
    const params = request.params as { ns: string };
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [params.ns]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    await deps.authorizer.require({
      principal,
      action,
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    if (gated) {
      await (deps.gate ?? allowAllPluginGate).requireEnabled(namespaceId, sourcePluginKey("database"));
    }
    return { namespaceId, namespacePublicId: params.ns };
  };

  app.get("/v3/namespaces/:ns/database/connections", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const { namespaceId, namespacePublicId } = await guard(request, "read", false);
    const items = await deps.connections.list(principal.orgId, namespaceId);
    return { items: items.map((item) => connectionDto(item, namespacePublicId)) };
  });

  app.post(
    "/v3/namespaces/:ns/database/connections",
    { preHandler: authenticate },
    async (request, reply) => {
      const principal = principalOf(request);
      const { namespaceId, namespacePublicId } = await guard(request, "write", true);
      const parsed = databaseConnectionCreateSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        throw invalid("invalid_request");
      }
      const connection = await deps.connections.create({
        orgId: principal.orgId,
        namespaceId,
        actorId: principal.userId,
        values: {
          ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
          driver: parsed.data.driver,
          dsnRef: parsed.data.dsn_ref,
          ...(parsed.data.schema_name === undefined
            ? {}
            : { schemaName: parsed.data.schema_name }),
          allowedTables: tableSpecs(parsed.data.allowed_tables),
        },
      });
      return reply.status(201).send(connectionDto(connection, namespacePublicId));
    },
  );

  app.get(
    "/v3/namespaces/:ns/database/connections/:id",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { namespaceId, namespacePublicId } = await guard(request, "read", false);
      const { id } = request.params as { id: string };
      const connection = await deps.connections.getByPublicId(principal.orgId, namespaceId, id);
      return connectionDto(connection, namespacePublicId);
    },
  );

  app.patch(
    "/v3/namespaces/:ns/database/connections/:id",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { namespaceId, namespacePublicId } = await guard(request, "write", true);
      const parsed = databaseConnectionUpdateSchema.safeParse(request.body ?? {});
      // driver is immutable: the update path has no driver argument by design.
      if (!parsed.success || parsed.data.driver !== undefined) {
        throw invalid("invalid_request");
      }
      const { id } = request.params as { id: string };
      const updated = await deps.connections.update({
        orgId: principal.orgId,
        namespaceId,
        publicId: id,
        actorId: principal.userId,
        values: {
          ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
          ...(parsed.data.dsn_ref === undefined ? {} : { dsnRef: parsed.data.dsn_ref }),
          ...(parsed.data.schema_name === undefined ? {} : { schemaName: parsed.data.schema_name }),
          ...(parsed.data.allowed_tables === undefined
            ? {}
            : { allowedTables: tableSpecs(parsed.data.allowed_tables) }),
        },
      });
      return connectionDto(updated, namespacePublicId);
    },
  );

  app.delete(
    "/v3/namespaces/:ns/database/connections/:id",
    { preHandler: authenticate },
    async (request, reply) => {
      const principal = principalOf(request);
      const { namespaceId } = await guard(request, "write", true);
      const { id } = request.params as { id: string };
      await deps.connections.softDelete(principal.orgId, namespaceId, id);
      return reply.status(204).send();
    },
  );

  app.post(
    "/v3/namespaces/:ns/database/connections/test",
    { preHandler: authenticate },
    async (request) => {
      await guard(request, "write", true);
      const body = objectOf(request.body);
      const parsed = databaseConnectionCreateSchema.safeParse({
        ...body,
        allowed_tables: body.allowed_tables ?? [],
      });
      if (!parsed.success) {
        throw invalid("invalid_request");
      }
      const result = await deps.connections.testDraft({
        values: {
          ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
          driver: parsed.data.driver,
          dsnRef: parsed.data.dsn_ref,
          ...(parsed.data.schema_name === undefined
            ? {}
            : { schemaName: parsed.data.schema_name }),
          allowedTables: tableSpecs(parsed.data.allowed_tables),
        },
      });
      return testDto(result);
    },
  );

  app.post(
    "/v3/namespaces/:ns/database/connections/:id/test",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { namespaceId } = await guard(request, "write", true);
      const { id } = request.params as { id: string };
      const result = await deps.connections.test(principal.orgId, namespaceId, id);
      return testDto(result);
    },
  );

  app.get(
    "/v3/namespaces/:ns/database/connections/:id/tables",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { namespaceId } = await guard(request, "read", false);
      const { id } = request.params as { id: string };
      const query = objectOf(request.query);
      if (query.search !== undefined && typeof query.search !== "string") {
        throw invalid("invalid_request");
      }
      const search = typeof query.search === "string" && query.search !== "" ? query.search : undefined;
      const offset = offsetOf(query.offset);
      const page = await deps.connections.listSchemaTables(principal.orgId, namespaceId, id, {
        ...(search === undefined ? {} : { search }),
        offset,
      });
      return {
        items: page.items.map((item) => ({ name: item.name })),
        truncated: page.truncated,
        offset: page.offset,
      };
    },
  );

  app.get(
    "/v3/namespaces/:ns/database/connections/:id/tables/:table/columns",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { namespaceId } = await guard(request, "read", false);
      const { id, table } = request.params as { id: string; table: string };
      if (table === "") {
        throw invalid("invalid_request");
      }
      const columns = await deps.connections.describeTable(principal.orgId, namespaceId, id, table);
      return {
        items: columns.map((column) => ({
          name: column.name,
          data_type: column.dataType,
          nullable: column.nullable,
          primary_key: column.primaryKey,
        })),
      };
    },
  );

  app.get(
    "/v3/namespaces/:ns/database/connections/:id/tables/:table/rows",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { namespaceId } = await guard(request, "read", false);
      const { id, table } = request.params as { id: string; table: string };
      if (table === "") {
        throw invalid("invalid_request");
      }
      const query = objectOf(request.query);
      const offset = offsetOf(query.offset);
      const limit = limitOf(query.limit);
      const page = await deps.connections.readRows(principal.orgId, namespaceId, id, table, offset, limit);
      return { columns: page.columns, rows: page.rows, offset, limit };
    },
  );

  if (deps.grants !== undefined) {
    const grants = deps.grants;
    app.get(
      "/v3/namespaces/:ns/database/connections/:id/grants",
      { preHandler: authenticate },
      async (request) => {
        const principal = principalOf(request);
        const { namespaceId } = await guard(request, "read", false);
        const { id } = request.params as { id: string };
        const summary = await grants.list(principal.orgId, namespaceId, id);
        return {
          default_level: summary.defaultLevel,
          overrides: summary.overrides.map((override) => ({
            api_key_id: override.apiKeyPublicId,
            api_key_name: override.apiKeyName,
            level: override.level,
          })),
        };
      },
    );

    app.put(
      "/v3/namespaces/:ns/database/connections/:id/grants/default",
      { preHandler: authenticate },
      async (request) => {
        const principal = principalOf(request);
        const { namespaceId } = await guard(request, "write", true);
        const parsed = databaseGrantSetSchema.safeParse(request.body ?? {});
        if (!parsed.success || parsed.data.level === null) {
          throw invalid("invalid_request");
        }
        const { id } = request.params as { id: string };
        const level = await grants.setDefault({
          orgId: principal.orgId,
          namespaceId,
          connection: id,
          actorId: principal.userId,
          level: parsed.data.level,
        });
        return { default_level: level };
      },
    );

    app.put(
      "/v3/namespaces/:ns/database/connections/:id/grants/api-keys/:apiKeyId",
      { preHandler: authenticate },
      async (request) => {
        const principal = principalOf(request);
        const { namespaceId } = await guard(request, "write", true);
        const parsed = databaseGrantSetSchema.safeParse(request.body ?? {});
        if (!parsed.success) {
          throw invalid("invalid_request");
        }
        const { id, apiKeyId } = request.params as { id: string; apiKeyId: string };
        const level = await grants.setApiKeyLevel({
          orgId: principal.orgId,
          namespaceId,
          connection: id,
          apiKeyPublicId: apiKeyId,
          level: parsed.data.level,
          ...(parsed.data.request === undefined
            ? {}
            : { requestPublicId: parsed.data.request }),
          actorId: principal.userId,
        });
        return { level };
      },
    );
  }

  app.post(
    "/v3/namespaces/:ns/database/connections/:id/query",
    { preHandler: authenticate },
    async (request) => {
      const principal = principalOf(request);
      const { namespaceId } = await guard(request, "read", false);
      const body = objectOf(request.body);
      const sql = body.sql;
      const rawParams = body.params;
      if (
        typeof sql !== "string" ||
        sql.trim() === "" ||
        (rawParams !== undefined && !Array.isArray(rawParams))
      ) {
        throw invalid("invalid_request");
      }
      const params: unknown[] = Array.isArray(rawParams) ? rawParams : [];
      const { id } = request.params as { id: string };
      const result = await deps.connections.queryReadonly({
        orgId: principal.orgId,
        namespaceId,
        actorId: principal.userId,
        publicId: id,
        sql,
        params,
      });
      return {
        columns: result.columns,
        rows: result.rows,
        truncated: result.truncated,
        row_count: result.rowCount,
        elapsed_ms: result.elapsedMs,
      };
    },
  );
}
