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
  effectiveGrantLevel,
  isDatabaseGrantLevel,
  type DatabaseGrantLevel,
} from "../domain/database-grant.js";
import type {
  ApiKeyDirectory,
  DatabaseGrantEffects,
  DatabaseGrantRepository,
  DatabaseGrantSummary,
} from "./database-grant-ports.js";
import type { Trx } from "./ports.js";

export interface DatabaseConnectionLookup {
  getByPublicId(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection>;
}

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const API_KEY_NOT_FOUND = (): AppError =>
  new AppError("not_found", 404, "api_key_not_found");

export class DatabaseGrantService {
  constructor(
    private readonly deps: {
      db: Db;
      repository: DatabaseGrantRepository;
      connections: DatabaseConnectionLookup;
      apiKeys: ApiKeyDirectory;
      effects?: DatabaseGrantEffects;
      outbox?: OutboxWriter;
    },
  ) {}

  async list(
    orgId: number,
    namespaceId: number,
    connectionPublicId: string,
  ): Promise<DatabaseGrantSummary> {
    const connection = await this.connectionOf(orgId, namespaceId, connectionPublicId);
    const rows = await this.deps.repository.listActiveByConnection(
      orgId,
      namespaceId,
      connection.id,
    );
    const defaultLevel = rows.find((row) => row.apiKeyId === null)?.level ?? "none";
    const overrideRows = rows.filter((row) => row.apiKeyId !== null);
    if (overrideRows.length === 0) {
      return { defaultLevel, overrides: [] };
    }
    const directory = new Map(
      (await this.deps.apiKeys.list(orgId)).map((entry) => [entry.id, entry]),
    );
    const overrides = overrideRows.flatMap((row) => {
      const entry = row.apiKeyId === null ? undefined : directory.get(row.apiKeyId);
      return entry === undefined
        ? []
        : [
            {
              apiKeyId: entry.id,
              apiKeyPublicId: entry.publicId,
              apiKeyName: entry.name,
              level: row.level,
            },
          ];
    });
    return { defaultLevel, overrides };
  }

  /** Resolves the effective level of one API key on a connection. */
  async effectiveLevelForConnection(
    connection: Pick<DatabaseConnection, "id" | "orgId" | "namespaceId" | "status">,
    apiKeyId: number,
  ): Promise<DatabaseGrantLevel> {
    const rows = await this.deps.repository.listActiveByConnection(
      connection.orgId,
      connection.namespaceId,
      connection.id,
    );
    const defaultLevel = rows.find((row) => row.apiKeyId === null)?.level ?? "none";
    const override = rows.find((row) => row.apiKeyId === apiKeyId)?.level;
    return effectiveGrantLevel(connection.status, override, defaultLevel);
  }

  /** Used when resolving an access request into a read override. */
  async grantReadInTransaction(
    trx: Trx,
    input: {
      orgId: number;
      namespaceId: number;
      connectionId: number;
      apiKeyId: number;
      actorId: number;
      before: DatabaseGrantLevel;
      after: DatabaseGrantLevel;
    },
  ): Promise<void> {
    await this.deps.repository.upsertOverride(trx, {
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      connectionId: input.connectionId,
      apiKeyId: input.apiKeyId,
      level: "read",
      actorId: input.actorId,
    });
    if (
      this.deps.effects !== undefined &&
      input.before !== input.after
    ) {
      await this.deps.effects.applyLevelChange(trx, {
        connectionId: input.connectionId,
        apiKeyId: input.apiKeyId,
        before: input.before,
        after: input.after,
      });
    }
    await this.outbox().append(
      trx,
      this.grantEvent(input.orgId, input.namespaceId, input.connectionId, input.apiKeyId, "read"),
    );
  }

  async setDefault(input: {
    orgId: number;
    namespaceId: number;
    connection: string;
    actorId: number;
    level: DatabaseGrantLevel;
  }): Promise<DatabaseGrantLevel> {
    const level = this.levelOf(input.level);
    const connection = await this.connectionOf(
      input.orgId,
      input.namespaceId,
      input.connection,
    );
    const rows = await this.deps.repository.listActiveByConnection(
      input.orgId,
      input.namespaceId,
      connection.id,
    );
    const beforeDefault = rows.find((row) => row.apiKeyId === null)?.level ?? "none";
    const overridden = new Set(
      rows.flatMap((row) => (row.apiKeyId === null ? [] : [row.apiKeyId])),
    );
    const targets =
      this.deps.effects !== undefined && connection.status === "active"
        ? await this.deps.apiKeys.list(input.orgId)
        : [];
    const storedLevel = level === "none" ? null : level;

    return withTransaction(this.deps.db, async (trx) => {
      if (storedLevel === null) {
        await this.deps.repository.removeDefault(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          connectionId: connection.id,
        });
      } else {
        await this.deps.repository.upsertDefault(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          connectionId: connection.id,
          level: storedLevel,
          actorId: input.actorId,
        });
      }
      if (this.deps.effects !== undefined && connection.status === "active") {
        for (const target of targets) {
          if (overridden.has(target.id)) {
            continue;
          }
          const before = effectiveGrantLevel(connection.status, null, beforeDefault);
          const after = effectiveGrantLevel(connection.status, null, level);
          if (before !== after) {
            await this.deps.effects.applyLevelChange(trx, {
              connectionId: connection.id,
              apiKeyId: target.id,
              before,
              after,
            });
          }
        }
      }
      await this.outbox().append(
        trx,
        this.grantEvent(input.orgId, input.namespaceId, connection.id, null, level),
      );
      return level;
    });
  }

  async setApiKeyLevel(input: {
    orgId: number;
    namespaceId: number;
    connection: string;
    apiKeyPublicId: string;
    level: DatabaseGrantLevel | null;
    requestPublicId?: string;
    actorId: number;
  }): Promise<DatabaseGrantLevel> {
    if (input.level !== null && !isDatabaseGrantLevel(input.level)) {
      throw INVALID("invalid_level");
    }
    const requested = input.level;
    const connection = await this.connectionOf(
      input.orgId,
      input.namespaceId,
      input.connection,
    );
    const apiKey = (
      await this.deps.apiKeys.resolve(input.orgId, [input.apiKeyPublicId])
    ).get(input.apiKeyPublicId);
    if (apiKey === undefined) {
      throw API_KEY_NOT_FOUND();
    }
    const rows = await this.deps.repository.listActiveByConnection(
      input.orgId,
      input.namespaceId,
      connection.id,
    );
    const defaultLevel = rows.find((row) => row.apiKeyId === null)?.level ?? "none";
    const existing = rows.find((row) => row.apiKeyId === apiKey.id);
    const before = effectiveGrantLevel(connection.status, existing?.level ?? null, defaultLevel);
    const after = effectiveGrantLevel(connection.status, requested, defaultLevel);

    return withTransaction(this.deps.db, async (trx) => {
      if (requested === null) {
        await this.deps.repository.removeOverride(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          connectionId: connection.id,
          apiKeyId: apiKey.id,
        });
      } else {
        await this.deps.repository.upsertOverride(trx, {
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          connectionId: connection.id,
          apiKeyId: apiKey.id,
          level: requested,
          actorId: input.actorId,
        });
      }
      if (this.deps.effects !== undefined) {
        if (before !== after) {
          await this.deps.effects.applyLevelChange(trx, {
            connectionId: connection.id,
            apiKeyId: apiKey.id,
            before,
            after,
          });
        }
        if (
          input.requestPublicId !== undefined &&
          requested !== null &&
          requested !== "none"
        ) {
          await this.deps.effects.completeAccessRequest(trx, {
            requestPublicId: input.requestPublicId,
            apiKeyId: apiKey.id,
            connectionId: connection.id,
          });
        }
      }
      await this.outbox().append(
        trx,
        this.grantEvent(
          input.orgId,
          input.namespaceId,
          connection.id,
          apiKey.id,
          requested ?? after,
        ),
      );
      return after;
    });
  }

  private async connectionOf(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DatabaseConnection> {
    return this.deps.connections.getByPublicId(orgId, namespaceId, publicId);
  }

  private levelOf(value: unknown): DatabaseGrantLevel {
    if (!isDatabaseGrantLevel(value)) {
      throw INVALID("invalid_level");
    }
    return value;
  }

  private outbox(): OutboxWriter {
    return this.deps.outbox ?? new PostgresOutboxWriter();
  }

  private grantEvent(
    orgId: number,
    namespaceId: number,
    connectionId: number,
    apiKeyId: number | null,
    level: DatabaseGrantLevel,
  ): EventEnvelope {
    return {
      event_id: createId(),
      event_type: "database.grant.changed",
      event_version: 1,
      aggregate_type: "database_connection",
      aggregate_id: String(connectionId),
      aggregate_version: 1,
      org_id: String(orgId),
      namespace_id: String(namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: createId(),
      payload: {
        connection_id: String(connectionId),
        api_key_id: apiKeyId === null ? null : String(apiKeyId),
        level,
      },
    };
  }
}
