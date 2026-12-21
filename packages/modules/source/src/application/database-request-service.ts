import {
  AppError,
  PostgresOutboxWriter,
  createId,
  withTransaction,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import type { DatabaseConnection } from "../domain/connection.js";
import {
  isDatabaseRequestStatus,
  type DatabaseRequestDecision,
  type DatabaseRequestStatus,
} from "../domain/database-request.js";
import type {
  DatabaseConnector,
  DatabaseQueryResult,
} from "./connection-ports.js";
import type { DatabaseConnectionService } from "./connection-service.js";
import { databaseConnectorConfig } from "./connection-service.js";
import type { DatabaseGrantService } from "./database-grant-service.js";
import type {
  DatabaseQueryRequest,
  DatabaseRequestRepository,
  DatabaseRequestView,
} from "./database-request-ports.js";
import type { DatabaseExecutionService } from "./database-execution-service.js";
import type { NamespaceAccess } from "./namespace-access.js";
import type { Trx } from "./ports.js";

const TTL_MS = 5 * 60 * 1000;
const MAX_SQL_BYTES = 16384;
const MAX_PARAMS = 256;
const MAX_PARAMS_TEXT_BYTES = 16384;
const MAX_REASON_CHARS = 1024;
const MAX_OUTSTANDING = 64;

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const REQUEST_NOT_FOUND = (): AppError =>
  new AppError("database_request_not_found", 404, "database_request_not_found");
const REQUEST_CONFLICT = (): AppError =>
  new AppError("database_request_conflict", 409, "database_request_conflict");
const TARGET_CHANGED = (): AppError =>
  new AppError("database_target_changed", 409, "database_target_changed");
const ACCESS_DENIED = (): AppError =>
  new AppError("database_access_denied", 403, "database_access_denied");
const CONNECTION_NOT_FOUND = (): AppError =>
  new AppError("database_connection_not_found", 404, "database_connection_not_found");

export interface DatabaseRequestApiKeyActor {
  orgId: number;
  namespaceId: number;
  apiKeyId: number;
  userId?: number;
}

export interface DatabaseRequestUserActor {
  orgId: number;
  namespaceId: number;
  actorId: number;
}

export interface DatabaseEnqueueResult {
  status: "pending" | "busy" | "no_connections";
  request?: string;
  executed: false;
}

export interface DatabaseRequestStatusResult {
  status: DatabaseRequestStatus;
  request: string;
  connection?: { id: string; name: string };
  result?: {
    columns: string[];
    rows: (string | null)[][];
    truncated: boolean;
    row_count: number;
    elapsed_ms: number;
    affected?: number;
  };
  error_code?: string;
  retry?: boolean;
}

export interface DatabaseRequestServiceDeps {
  db: Db;
  repository: DatabaseRequestRepository;
  connections: Pick<
    DatabaseConnectionService,
    "getByPublicId" | "getById" | "list"
  >;
  grants: DatabaseGrantService;
  execution: DatabaseExecutionService;
  connector: Pick<DatabaseConnector, "targetFingerprint" | "validateReadonlyQuery">;
  namespaceAccess: NamespaceAccess;
  outbox?: OutboxWriter;
  now?: () => Date;
}

export class DatabaseRequestService {
  constructor(private readonly deps: DatabaseRequestServiceDeps) {}

  async enqueueExecute(
    actor: DatabaseRequestApiKeyActor,
    connectionPublicId: string,
    sql: string,
    params?: unknown[],
  ): Promise<DatabaseEnqueueResult> {
    const validatedSql = this.sqlOf(sql);
    const normalized = this.paramsOf(params);
    const connection = await this.deps.connections.getByPublicId(
      actor.orgId,
      actor.namespaceId,
      connectionPublicId,
    );
    if (connection.status !== "active") {
      throw CONNECTION_NOT_FOUND();
    }
    const level = await this.deps.grants.effectiveLevelForConnection(
      connection,
      actor.apiKeyId,
    );
    if (level !== "ask") {
      throw ACCESS_DENIED();
    }
    const targetHash = await this.deps.connector.targetFingerprint(
      databaseConnectorConfig(connection),
    );
    return this.enqueue({
      orgId: actor.orgId,
      namespaceId: actor.namespaceId,
      connectionId: connection.id,
      apiKeyId: actor.apiKeyId,
      requestKind: "execute",
      action: "execute",
      reason: "",
      sql: validatedSql,
      params: normalized.params,
      paramsText: normalized.paramsText,
      targetHash,
    });
  }

  async enqueueAccess(
    actor: Omit<DatabaseRequestApiKeyActor, "namespaceId">,
    input: {
      namespaceId: number;
      reason: string;
      sql?: string;
      params?: unknown[];
    },
  ): Promise<DatabaseEnqueueResult> {
    await this.deps.namespaceAccess.requireRead(
      {
        kind: "api_key",
        userId: actor.userId ?? 0,
        orgId: actor.orgId,
        apiKeyId: actor.apiKeyId,
      },
      input.namespaceId,
    );
    const reason = this.reasonOf(input.reason);
    const hasSql = input.sql !== undefined && input.sql !== null;
    if (!hasSql && input.params !== undefined) {
      throw INVALID("invalid_request");
    }
    let sql = "";
    let normalized = { params: [] as unknown[], paramsText: "[]" };
    if (hasSql) {
      sql = this.sqlOf(input.sql as string);
      this.validateReadonly(sql);
      normalized = this.paramsOf(input.params);
    }
    const connections = await this.deps.connections.list(actor.orgId, input.namespaceId);
    if (!connections.some((connection) => connection.status === "active")) {
      return { status: "no_connections", executed: false };
    }
    return this.enqueue({
      orgId: actor.orgId,
      namespaceId: input.namespaceId,
      connectionId: null,
      apiKeyId: actor.apiKeyId,
      requestKind: "access",
      action: hasSql ? "query" : null,
      reason,
      sql,
      params: normalized.params,
      paramsText: normalized.paramsText,
      targetHash: "",
    });
  }

  async namespaceOfApiKeyRequest(
    orgId: number,
    apiKeyId: number,
    requestPublicId: string,
  ): Promise<number | undefined> {
    const request = await this.deps.repository.findForApiKey(
      orgId,
      apiKeyId,
      requestPublicId,
    );
    return request?.namespaceId;
  }

  async list(
    orgId: number,
    namespaceId: number,
    status: DatabaseRequestStatus = "pending",
  ): Promise<DatabaseRequestView[]> {
    if (!isDatabaseRequestStatus(status)) {
      throw INVALID("invalid_argument");
    }
    return this.deps.repository.listViews(orgId, namespaceId, status, this.now());
  }

  async resolve(
    actor: DatabaseRequestUserActor,
    requestPublicId: string,
    input: { decision: DatabaseRequestDecision; connectionPublicId?: string },
  ): Promise<DatabaseRequestView> {
    const request = await this.deps.repository.findScope(
      actor.orgId,
      actor.namespaceId,
      requestPublicId,
    );
    if (request === undefined) {
      throw REQUEST_NOT_FOUND();
    }
    const now = this.now();
    if (request.status !== "pending" || request.expiresAt.getTime() <= now.getTime()) {
      throw REQUEST_CONFLICT();
    }
    if (input.decision === "deny") {
      await this.finishDecision(actor, request, "deny", "denied", {}, now);
      return this.viewOf(actor, requestPublicId);
    }
    if (input.decision === "read") {
      if (request.requestKind !== "access" || request.connectionId !== null) {
        throw INVALID("invalid_request");
      }
      if (input.connectionPublicId === undefined) {
        throw INVALID("connection_id_required");
      }
      const connection = await this.requireActiveConnection(
        actor.orgId,
        actor.namespaceId,
        input.connectionPublicId,
      );
      const current = await this.deps.grants.effectiveLevelForConnection(
        connection,
        request.apiKeyId,
      );
      if (current !== "none") {
        throw REQUEST_CONFLICT();
      }
      await withTransaction(this.deps.db, async (trx) => {
        const claimed = await this.claim(trx, actor, requestPublicId, now);
        await this.deps.grants.grantReadInTransaction(trx, {
          orgId: actor.orgId,
          namespaceId: actor.namespaceId,
          connectionId: connection.id,
          apiKeyId: request.apiKeyId,
          actorId: actor.actorId,
          before: "none",
          after: "read",
        });
        await this.deps.repository.finish(trx, claimed.id, {
          status: "granted",
          answer: {
            connection: { id: connection.publicId, name: connection.name },
          },
          responseExpiresAt: this.expiry(now),
          now,
        });
        await this.outbox().append(
          trx,
          this.resolvedEvent(request, "read", "granted", actor.actorId),
        );
      });
      return this.viewOf(actor, requestPublicId);
    }
    if (input.decision !== "once") {
      throw INVALID("invalid_request");
    }
    const executionPlan = await this.prepareOnce(actor, request, input.connectionPublicId, now);
    const claimed = await withTransaction(this.deps.db, (trx) =>
      this.claim(trx, actor, requestPublicId, now),
    );
    let status: "completed" | "failed";
    let answer: Record<string, unknown>;
    try {
      const result =
        request.requestKind === "execute"
          ? await this.deps.execution.execute(
              this.executionActor(actor, request.apiKeyId),
              executionPlan.connection.publicId,
              request.sql,
              request.params,
              request.publicId,
            )
          : await this.deps.execution.query(
              this.executionActor(actor, request.apiKeyId),
              executionPlan.connection.publicId,
              request.sql,
              request.params,
              request.publicId,
            );
      status = "completed";
      answer = {
        connection: {
          id: executionPlan.connection.publicId,
          name: executionPlan.connection.name,
        },
        result: this.resultOf(result),
      };
    } catch (error) {
      status = "failed";
      answer = {
        connection: {
          id: executionPlan.connection.publicId,
          name: executionPlan.connection.name,
        },
        error_code: error instanceof AppError ? error.message : "query_failed",
        retry: false,
      };
    }
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.finish(trx, claimed.id, {
        status,
        answer,
        responseExpiresAt: this.expiry(this.now()),
        now: this.now(),
      });
      await this.outbox().append(
        trx,
        this.resolvedEvent(request, "once", status, actor.actorId),
      );
    });
    return this.viewOf(actor, requestPublicId);
  }

  async status(
    actor: { orgId: number; apiKeyId: number },
    requestPublicId: string,
  ): Promise<DatabaseRequestStatusResult> {
    const now = this.now();
    const request = await this.deps.repository.findForApiKey(
      actor.orgId,
      actor.apiKeyId,
      requestPublicId,
    );
    const unavailable: DatabaseRequestStatusResult = {
      status: "unavailable",
      request: requestPublicId,
    };
    if (request === undefined) {
      return unavailable;
    }
    if (request.status === "pending") {
      if (request.expiresAt.getTime() <= now.getTime()) {
        await withTransaction(this.deps.db, (trx) =>
          this.deps.repository.finish(trx, request.id, {
            status: "unavailable",
            answer: null,
            responseExpiresAt: null,
            now,
          }),
        );
        return unavailable;
      }
      return { status: "pending", request: requestPublicId };
    }
    if (request.status === "executing") {
      if (request.expiresAt.getTime() > now.getTime()) {
        return { status: "pending", request: requestPublicId };
      }
      const staleAnswer = { retry: false };
      const marked = await withTransaction(this.deps.db, (trx) =>
        this.deps.repository.markStaleExecuting(trx, {
          orgId: actor.orgId,
          apiKeyId: actor.apiKeyId,
          publicId: requestPublicId,
          now,
          answer: staleAnswer,
          responseExpiresAt: this.expiry(now),
        }),
      );
      if (marked === undefined) {
        return unavailable;
      }
      const consumed = await withTransaction(this.deps.db, (trx) =>
        this.deps.repository.consumeAnswer(trx, marked.id, now),
      );
      return consumed
        ? { status: "unknown", request: requestPublicId, retry: false }
        : unavailable;
    }
    if (
      request.status === "unavailable" ||
      request.answer === null ||
      request.consumedAt !== null ||
      request.responseExpiresAt === null ||
      request.responseExpiresAt.getTime() <= now.getTime()
    ) {
      return unavailable;
    }
    const consumed = await withTransaction(this.deps.db, (trx) =>
      this.deps.repository.consumeAnswer(trx, request.id, now),
    );
    if (!consumed) {
      return unavailable;
    }
    const answer =
      typeof request.answer === "object" &&
      request.answer !== null &&
      !Array.isArray(request.answer)
        ? (request.answer as Record<string, unknown>)
        : {};
    return {
      ...answer,
      status: request.status,
      request: requestPublicId,
    } as DatabaseRequestStatusResult;
  }

  private async prepareOnce(
    actor: DatabaseRequestUserActor,
    request: DatabaseQueryRequest,
    connectionPublicId: string | undefined,
    now: Date,
  ): Promise<{ connection: DatabaseConnection }> {
    if (request.requestKind === "execute") {
      if (request.connectionId === null) {
        throw REQUEST_CONFLICT();
      }
      let connection: DatabaseConnection;
      try {
        connection = await this.deps.connections.getById(
          actor.orgId,
          actor.namespaceId,
          request.connectionId,
        );
      } catch (error) {
        if (error instanceof AppError && error.status === 404) {
          throw TARGET_CHANGED();
        }
        throw error;
      }
      if (connection.status !== "active") {
        throw TARGET_CHANGED();
      }
      const targetHash = await this.deps.connector.targetFingerprint(
        databaseConnectorConfig(connection),
      );
      if (targetHash !== request.targetHash) {
        throw TARGET_CHANGED();
      }
      const level = await this.deps.grants.effectiveLevelForConnection(
        connection,
        request.apiKeyId,
      );
      if (level !== "ask") {
        throw REQUEST_CONFLICT();
      }
      if (request.expiresAt.getTime() <= now.getTime()) {
        throw REQUEST_CONFLICT();
      }
      return { connection };
    }
    if (request.requestKind === "access") {
      if (connectionPublicId === undefined) {
        throw INVALID("connection_id_required");
      }
      if (request.sql.trim() === "" || request.action !== "query") {
        throw INVALID("sql_required");
      }
      const connection = await this.requireActiveConnection(
        actor.orgId,
        actor.namespaceId,
        connectionPublicId,
      );
      return { connection };
    }
    throw INVALID("invalid_request");
  }

  private async requireActiveConnection(
    orgId: number,
    namespaceId: number,
    connectionPublicId: string,
  ): Promise<DatabaseConnection> {
    const connection = await this.deps.connections.getByPublicId(
      orgId,
      namespaceId,
      connectionPublicId,
    );
    if (connection.status !== "active") {
      throw CONNECTION_NOT_FOUND();
    }
    return connection;
  }

  private async claim(
    trx: Trx,
    actor: DatabaseRequestUserActor,
    requestPublicId: string,
    now: Date,
  ): Promise<DatabaseQueryRequest> {
    const claimed = await this.deps.repository.claimPending(trx, {
      orgId: actor.orgId,
      namespaceId: actor.namespaceId,
      publicId: requestPublicId,
      actorId: actor.actorId,
      now,
      executingUntil: this.expiry(now),
    });
    if (claimed === undefined) {
      throw REQUEST_CONFLICT();
    }
    return claimed;
  }

  private async finishDecision(
    actor: DatabaseRequestUserActor,
    request: DatabaseQueryRequest,
    decision: DatabaseRequestDecision,
    status: DatabaseRequestStatus,
    answer: unknown,
    now: Date,
  ): Promise<void> {
    await withTransaction(this.deps.db, async (trx) => {
      const claimed = await this.claim(trx, actor, request.publicId, now);
      await this.deps.repository.finish(trx, claimed.id, {
        status,
        answer,
        responseExpiresAt: status === "denied" ? this.expiry(now) : null,
        now,
      });
      await this.outbox().append(
        trx,
        this.resolvedEvent(request, decision, status, actor.actorId),
      );
    });
  }

  private async viewOf(
    actor: DatabaseRequestUserActor,
    publicId: string,
  ): Promise<DatabaseRequestView> {
    const view = await this.deps.repository.findView(
      actor.orgId,
      actor.namespaceId,
      publicId,
    );
    if (view === undefined) {
      throw REQUEST_NOT_FOUND();
    }
    return view;
  }

  private async enqueue(input: {
    orgId: number;
    namespaceId: number;
    connectionId: number | null;
    apiKeyId: number;
    requestKind: "access" | "execute";
    action: "query" | "execute" | null;
    reason: string;
    sql: string;
    params: unknown[];
    paramsText: string;
    targetHash: string;
  }): Promise<DatabaseEnqueueResult> {
    const now = this.now();
    const expiresAt = this.expiry(now);
    const outcome = await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.expireStale(
        trx,
        input.apiKeyId,
        now,
        this.expiry(now),
      );
      if (
        (await this.deps.repository.countOutstanding(trx, input.orgId, now)) >=
        MAX_OUTSTANDING
      ) {
        return undefined;
      }
      const inserted = await this.deps.repository.insert(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        connectionId: input.connectionId,
        apiKeyId: input.apiKeyId,
        requestKind: input.requestKind,
        action: input.action,
        reason: input.reason,
        sql: input.sql,
        params: input.params,
        paramsText: input.paramsText,
        targetHash: input.targetHash,
        expiresAt,
        now,
      });
      if (inserted === undefined) {
        return undefined;
      }
      await this.outbox().append(trx, this.queuedEvent(inserted));
      return inserted;
    });
    if (outcome === undefined) {
      return { status: "busy", executed: false };
    }
    return { status: "pending", request: outcome.publicId, executed: false };
  }

  private sqlOf(value: unknown): string {
    if (typeof value !== "string" || value.trim() === "") {
      throw INVALID("invalid_request");
    }
    if (Buffer.byteLength(value, "utf8") > MAX_SQL_BYTES) {
      throw INVALID("invalid_request");
    }
    return value;
  }

  private paramsOf(value: unknown): { params: unknown[]; paramsText: string } {
    const params = value === undefined ? [] : value;
    if (!Array.isArray(params) || params.length > MAX_PARAMS) {
      throw INVALID("invalid_request");
    }
    for (const entry of params) {
      if (
        entry === null ||
        typeof entry === "string" ||
        typeof entry === "boolean" ||
        (typeof entry === "number" && Number.isFinite(entry))
      ) {
        continue;
      }
      throw INVALID("invalid_request");
    }
    const paramsText = JSON.stringify(params);
    if (Buffer.byteLength(paramsText, "utf8") > MAX_PARAMS_TEXT_BYTES) {
      throw INVALID("invalid_request");
    }
    return { params, paramsText };
  }

  private reasonOf(value: unknown): string {
    if (typeof value !== "string") {
      throw INVALID("invalid_request");
    }
    const trimmed = value.trim();
    if (trimmed === "" || trimmed.length > MAX_REASON_CHARS) {
      throw INVALID("invalid_request");
    }
    return trimmed;
  }

  private validateReadonly(sql: string): void {
    const validate = this.deps.connector.validateReadonlyQuery;
    if (validate !== undefined) {
      validate.call(this.deps.connector, sql);
      return;
    }
    const trimmed = sql.trim();
    if (
      !/^(select|with)\b/i.test(trimmed) ||
      trimmed.includes(";") ||
      /\b(insert|update|delete|drop|alter|create|truncate)\b/i.test(trimmed)
    ) {
      throw new AppError("read_only_statement", 400, "read_only_statement");
    }
  }

  private executionActor(
    actor: DatabaseRequestUserActor,
    apiKeyId: number,
  ): {
    orgId: number;
    namespaceId: number;
    principalKind: "api_key";
    principalId: number;
    actorId: number;
  } {
    return {
      orgId: actor.orgId,
      namespaceId: actor.namespaceId,
      principalKind: "api_key",
      principalId: apiKeyId,
      actorId: actor.actorId,
    };
  }

  private resultOf(result: DatabaseQueryResult): Record<string, unknown> {
    return {
      columns: result.columns,
      rows: result.rows,
      truncated: result.truncated,
      row_count: result.rowCount,
      elapsed_ms: result.elapsedMs,
      ...(result.affected === undefined ? {} : { affected: result.affected }),
    };
  }

  private now(): Date {
    return (this.deps.now ?? (() => new Date()))();
  }

  private expiry(now: Date): Date {
    return new Date(now.getTime() + TTL_MS);
  }

  private outbox(): OutboxWriter {
    return this.deps.outbox ?? new PostgresOutboxWriter();
  }

  private queuedEvent(request: DatabaseQueryRequest): EventEnvelope {
    return {
      event_id: createId(),
      event_type: "db.request.queued",
      event_version: 1,
      aggregate_type: "database_request",
      aggregate_id: String(request.id),
      aggregate_version: 1,
      org_id: String(request.orgId),
      namespace_id: String(request.namespaceId),
      occurred_at: this.now().toISOString(),
      trace_id: createId(),
      payload: {
        request_id: String(request.id),
        connection_id:
          request.connectionId === null ? null : String(request.connectionId),
        api_key_id: String(request.apiKeyId),
        request_kind: request.requestKind,
      },
    };
  }

  private resolvedEvent(
    request: DatabaseQueryRequest,
    decision: DatabaseRequestDecision,
    status: DatabaseRequestStatus,
    actorId: number,
  ): EventEnvelope {
    return {
      event_id: createId(),
      event_type: "db.request.resolved",
      event_version: 1,
      aggregate_type: "database_request",
      aggregate_id: String(request.id),
      aggregate_version: 1,
      org_id: String(request.orgId),
      namespace_id: String(request.namespaceId),
      occurred_at: this.now().toISOString(),
      trace_id: createId(),
      payload: {
        request_id: String(request.id),
        decision,
        status,
        connection_id:
          request.connectionId === null ? null : String(request.connectionId),
        api_key_id: String(request.apiKeyId),
        actor_id: String(actorId),
      },
    };
  }
}
