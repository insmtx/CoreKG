import { AppError } from "@corekg/framework";
import {
  databaseConnectorConfig,
  type DatabaseConnectionService,
  type DatabaseConnector,
  type DatabaseGrantService,
  type DatabaseQueryResult,
} from "@corekg/source";
import {
  QUERY_DEFAULT_TIMEOUT_MS,
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  truncateResult,
  type QueryExecutionInput,
  type QueryExecutionResult,
  type QueryPrincipal,
  type QuerySourceDescriptor,
  type QuerySourcePort,
} from "../../domain/query.js";

/** The two kinds share one execution kernel; only the registry kind differs (R10). */
export type DatabaseSourceKind = "database_connection" | "olap";

export interface DatabaseSourceDeps {
  connections: Pick<DatabaseConnectionService, "getByPublicId">;
  connector: Pick<DatabaseConnector, "queryReadonly" | "validateReadonlyQuery">;
  /** Missing grants fail closed for api_key principals. */
  grants?: Pick<DatabaseGrantService, "effectiveLevelForConnection">;
}

/** Same bound as the contracts queryRun params array. */
const MAX_PARAMS = 256;

const INVALID_CAPS = (): AppError =>
  new AppError("invalid_source_capabilities", 400, "invalid_source_capabilities");
const INVALID_PARAMS = (): AppError =>
  new AppError("invalid_params", 400, "invalid_params");
const QUERY_REQUIRED = (): AppError => new AppError("query_required", 400, "query_required");
const CONNECTION_NOT_FOUND = (): AppError =>
  new AppError("database_connection_not_found", 404, "database_connection_not_found");
const CONNECTION_DISABLED = (): AppError =>
  new AppError("database_connection_disabled", 409, "database_connection_disabled");
const GRANT_DENIED = (): AppError =>
  new AppError("database_grant_denied", 403, "database_grant_denied");

const requireApiKeyId = (principal: QueryPrincipal): number => {
  if (principal.apiKeyId === undefined) {
    throw new AppError("api_key_principal_required", 403, "api_key_principal_required");
  }
  return principal.apiKeyId;
};

/** JSON scalars only: objects/arrays/undefined never reach the driver. */
const isScalarParam = (value: unknown): boolean =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean";

const DISPLAY_NAMES: Record<DatabaseSourceKind, string> = {
  database_connection: "Database connection",
  olap: "OLAP source",
};

/**
 * Federated-query adapter over governed database connections. Statements run
 * read-only through the source module connector; errors surface as stable
 * codes only — never DSN refs, driver messages or SQL text.
 */
export class DatabaseSource implements QuerySourcePort {
  readonly kind: DatabaseSourceKind;

  constructor(kind: DatabaseSourceKind, private readonly deps: DatabaseSourceDeps) {
    this.kind = kind;
  }

  async describe(input: {
    orgId: number;
    namespaceId: number;
    sourcePublicId: string;
  }): Promise<QuerySourceDescriptor> {
    return {
      kind: this.kind,
      sourcePublicId: input.sourcePublicId,
      displayName: DISPLAY_NAMES[this.kind],
      capabilities: {},
      limits: { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: QUERY_DEFAULT_TIMEOUT_MS },
    };
  }

  async execute(input: QueryExecutionInput): Promise<QueryExecutionResult> {
    const connectionId = input.source.capabilities.connection_id;
    if (typeof connectionId !== "string" || connectionId.trim() === "") {
      throw INVALID_CAPS();
    }
    const connection = await this.deps.connections.getByPublicId(
      input.orgId,
      input.namespaceId,
      connectionId.trim(),
    );
    // A structurally incomplete fake may resolve nullish: treat it as absent.
    if (!connection) {
      throw CONNECTION_NOT_FOUND();
    }
    if (connection.status !== "active") {
      throw CONNECTION_DISABLED();
    }
    if (input.principal.kind === "api_key") {
      const apiKeyId = requireApiKeyId(input.principal);
      if (this.deps.grants === undefined) throw GRANT_DENIED();
      const level = await this.deps.grants.effectiveLevelForConnection(connection, apiKeyId);
      // "ask" needs an interactive approval the query path cannot offer.
      if (level !== "read" && level !== "write") throw GRANT_DENIED();
    }
    const sqlText = input.query ?? input.input?.sql;
    if (typeof sqlText !== "string" || sqlText.trim() === "") {
      throw QUERY_REQUIRED();
    }
    const rawParams = input.params ?? input.input?.params;
    let params: unknown[] | undefined;
    if (rawParams !== undefined) {
      if (!Array.isArray(rawParams) || rawParams.length > MAX_PARAMS || !rawParams.every(isScalarParam)) {
        throw INVALID_PARAMS();
      }
      params = rawParams;
    }
    try {
      this.deps.connector.validateReadonlyQuery?.(sqlText);
    } catch {
      throw new AppError("invalid_query", 400, "invalid_query");
    }
    let result: DatabaseQueryResult;
    try {
      result = await this.deps.connector.queryReadonly(
        databaseConnectorConfig(connection),
        sqlText,
        params,
      );
    } catch {
      throw new AppError("database_query_failed", 502, "database_query_failed");
    }
    const rows = result.rows.map((row) => row.map((cell) => (cell == null ? null : String(cell))));
    return truncateResult(
      {
        columns: [...result.columns],
        rows,
        rowCount: rows.length,
        bytesReturned: 0,
        truncated: result.truncated === true,
        elapsedMs: result.elapsedMs,
      },
      input.limits,
    );
  }
}
