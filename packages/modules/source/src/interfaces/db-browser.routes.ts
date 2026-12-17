import { AppError, allowAllPluginGate, type AppServer, type NamespacePluginGate } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import { effectiveSourceConfig, type SourceService } from "../application/source-service.js";
import type { DatabaseConnectionResolver } from "../application/connection-ports.js";
import type { SourceConnector } from "../application/ports.js";
import { sourcePluginKey, type Source, type SourceType } from "../domain/source.js";
import type {
  AuthorizerLike,
  SourceAuthenticator,
  SpaceDirectoryLike,
} from "./source.routes.js";

export interface DbBrowserRouteDeps {
  service: SourceService;
  connectors: Map<SourceType, SourceConnector>;
  authenticator: SourceAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  gate?: NamespacePluginGate;
  connections?: DatabaseConnectionResolver;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (): AppError => new AppError("source_not_found", 404, "source_not_found");

/** Read-only views over a database source's configured tables; never arbitrary SQL. */
export function registerDbBrowserRoutes(app: AppServer, deps: DbBrowserRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const sourceOf = async (request: FastifyRequest, publicId: string): Promise<Source> => {
    const source = await deps.service.get(principalOf(request).orgId, publicId);
    await deps.authorizer.require({
      principal: principalOf(request),
      action: "read",
      resourceType: "source",
      resourceId: source.id,
      namespaceId: source.namespaceId,
    });
    if (source.sourceType !== "database") {
      throw invalid("source_not_database");
    }
    const connector = deps.connectors.get("database");
    if (
      connector?.listTables === undefined ||
      connector.readRows === undefined
    ) {
      throw invalid("database_browsing_unavailable");
    }
    return source;
  };

  const databaseConnectorOf = (): SourceConnector & {
    listTables(
      config: unknown,
    ): Array<{ name: string; primaryKey?: string; keyColumns?: string[]; columns: string[] }>;
    readRows(
      config: unknown,
      table: string,
      offset: number,
      limit: number,
    ): Promise<{ columns: string[]; rows: string[][] }>;
  } => {
    const connector = deps.connectors.get("database");
    if (connector?.listTables === undefined || connector.readRows === undefined) {
      throw invalid("database_browsing_unavailable");
    }
    return connector as SourceConnector & {
      listTables(
        config: unknown,
      ): Array<{ name: string; primaryKey?: string; keyColumns?: string[]; columns: string[] }>;
      readRows(
        config: unknown,
        table: string,
        offset: number,
        limit: number,
      ): Promise<{ columns: string[]; rows: string[][] }>;
    };
  };

  app.get("/v3/sources/:id/db/tables", { preHandler: authenticate }, async (request) => {
    const source = await sourceOf(request, paramId(request));
    const items = databaseConnectorOf().listTables(await deps.service.effectiveConfig(source));
    return {
      items: items.map((table) => ({
        name: table.name,
        ...(table.primaryKey === undefined ? {} : { primary_key: table.primaryKey }),
        ...(table.keyColumns === undefined ? {} : { key_columns: table.keyColumns }),
        columns: table.columns,
      })),
    };
  });

  app.get(
    "/v3/sources/:id/db/tables/:table/rows",
    { preHandler: authenticate },
    async (request) => {
      const source = await sourceOf(request, paramId(request));
      const { table } = request.params as { table: string };
      const query = objectOf(request.query);
      const offset = offsetOf(query.offset);
      const limit = limitOf(query.limit);
      const page = await databaseConnectorOf().readRows(
        await deps.service.effectiveConfig(source),
        table,
        offset,
        limit,
      );
      return { columns: page.columns, rows: page.rows, offset, limit };
    },
  );

  // Validates a config the user is still editing; no source row exists yet.
  app.post("/v3/sources/db/test", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const body = objectOf(request.body);
    const publicId = String(body.namespace_id ?? "");
    const [namespaceId] = await deps.spaces.resolve(principal.orgId, [publicId]);
    if (namespaceId === undefined) {
      throw new AppError("not_found", 404, "namespace_not_found");
    }
    await deps.authorizer.require({
      principal,
      action: "write",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    await (deps.gate ?? allowAllPluginGate).requireEnabled(namespaceId, sourcePluginKey("database"));
    const connector = databaseConnectorOf();
    try {
      const config = await effectiveSourceConfig(
        { sourceType: "database", orgId: principal.orgId, namespaceId, config: body.config ?? {} },
        deps.connections,
      );
      connector.validateConfig(config);
      const table = connector.listTables(config)[0];
      if (table === undefined) {
        throw invalid("tables_required");
      }
      // A one-row read is the cheapest proof the DSN actually connects.
      await connector.readRows(config, table.name, 0, 1);
      return { connection_status: "valid", failure_reason: "" };
    } catch (error) {
      return {
        connection_status: "invalid",
        // Raw driver errors carry DSN-derived host/user text; only AppError messages are safe.
        failure_reason: error instanceof AppError ? error.message : "connection_failed",
      };
    }
  });
}

function paramId(request: FastifyRequest): string {
  const id = (request.params as { id?: string }).id;
  if (id === undefined || id === "") {
    throw notFound();
  }
  return id;
}

export function offsetOf(value: unknown): number {
  const offset = integerOf(value);
  if (offset === undefined) {
    return 0;
  }
  if (offset < 0) {
    throw invalid("invalid_offset");
  }
  return offset;
}

export function limitOf(value: unknown): number {
  const limit = integerOf(value);
  if (limit === undefined) {
    return DEFAULT_LIMIT;
  }
  if (limit < 1 || limit > MAX_LIMIT) {
    throw invalid("limit_must_be_1_to_200");
  }
  return limit;
}

function integerOf(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const text = String(value);
  if (!/^-?[0-9]+$/.test(text)) {
    throw invalid("invalid_integer_query");
  }
  return Number(text);
}

export function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}
