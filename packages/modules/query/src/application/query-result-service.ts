import {
  AppError,
  createId,
  getRequestContext,
  PostgresOutboxWriter,
  withTransaction,
  writeAuditLog,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventEnvelope } from "@corekg/contracts";
import {
  SENSITIVITY_LEVELS,
  type Authorizer,
  type SensitivityGate,
  type SensitivityLevel,
} from "@corekg/permission";
import type { CatalogAsset, CatalogServicePort } from "@corekg/catalog";
import { QUERY_MAX_BYTES } from "../domain/query.js";
import type { QueryActor } from "./query-execution-service.js";
import type {
  FileServicePort,
  QueryRepository,
  QuerySavedResult,
  Trx,
} from "./ports.js";

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const RUN_NOT_FOUND = (): AppError =>
  new AppError("query_run_not_found", 404, "query_run_not_found");
const RUN_FAILED = (): AppError => new AppError("query_run_failed", 400, "query_run_failed");
const EMPTY = (): AppError => new AppError("empty_result", 400, "empty_result");
const BAD_SHAPE = (): AppError =>
  new AppError("invalid_result_shape", 400, "invalid_result_shape");
const TOO_LARGE = (): AppError =>
  new AppError("query_result_too_large", 413, "query_result_too_large");

export interface SaveQueryResultInput {
  runPublicId: string;
  title: string;
  columns: string[];
  rows: Array<Array<string | null>>;
  sensitivity?: SensitivityLevel;
}

export interface QueryResultServiceDeps {
  db: Db;
  repository: QueryRepository;
  files: FileServicePort;
  /** Optional; without it the save succeeds with assetPublicId null (audit marks it). */
  catalog?: CatalogServicePort;
  authorizer: Authorizer;
  sensitivity: SensitivityGate;
  outbox?: OutboxWriter;
  now?: () => Date;
  logger?: { warn(obj: Record<string, unknown>, msg: string): void };
}

export interface SaveQueryResultOutput {
  savedResult: QuerySavedResult;
  /** Run public id (the row only keeps the internal id); needed by the T5 DTO. */
  runPublicId: string;
  filePublicId: string;
  assetPublicId: string | null;
}

/**
 * Explicit save of a run result as a governed asset (R7): the table snapshot
 * goes to storage first, then one transaction writes the row + audit + outbox;
 * catalog registration/lineage run after commit and fully compensate (archive,
 * row delete, object discard) on failure. Note: a failed catalog leaves the
 * already-committed query.result.saved audit/outbox rows behind — inherent to
 * the R7 pattern; consumers must treat the saved row as the existence check.
 */
export class QueryResultService {
  private readonly repository: QueryRepository;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: QueryResultServiceDeps) {
    this.repository = deps.repository;
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async save(actor: QueryActor, input: SaveQueryResultInput): Promise<SaveQueryResultOutput> {
    const orgId = positiveInt(actor.orgId, "orgId");
    const namespaceId = positiveInt(actor.namespaceId, "namespaceId");
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (title.length < 1 || title.length > 255) throw INVALID("title must be 1..255 characters");
    const columns = Array.isArray(input.columns) ? input.columns : [];
    const rows = Array.isArray(input.rows) ? input.rows : [];
    if (columns.length < 1 || rows.length < 1) throw EMPTY();
    if (rows.some((row) => !Array.isArray(row) || row.length !== columns.length)) {
      throw BAD_SHAPE();
    }
    if (Buffer.byteLength(JSON.stringify({ columns, rows }), "utf8") > QUERY_MAX_BYTES) {
      throw TOO_LARGE();
    }
    const sensitivity: SensitivityLevel = input.sensitivity ?? "internal";
    if (!(SENSITIVITY_LEVELS as readonly string[]).includes(sensitivity)) {
      throw INVALID(`unknown sensitivity: ${String(sensitivity)}`);
    }

    const run = await this.repository.findRunByPublicId(this.deps.db, {
      orgId,
      namespaceId,
      publicId: input.runPublicId,
    });
    if (run === null) throw RUN_NOT_FOUND();
    if (run.status === "failed" && run.rowCount === 0) throw RUN_FAILED();

    // QueryPrincipal is structurally identical to AuthorizerPrincipal.
    const principal = actor.principal;
    await this.deps.authorizer.require({
      principal,
      action: "write",
      resourceType: "space",
      resourceId: namespaceId,
      namespaceId,
    });
    await this.deps.sensitivity.requireRead({
      principal,
      namespaceId,
      sensitivity,
      resourceType: "space",
    });

    const file = await this.deps.files.putTableSnapshot({
      orgId,
      namespaceId,
      ownerKey: "query",
      purpose: "saved_result",
      filename: `query-run-${run.publicId}.json`,
      columns,
      rows,
      sensitivity,
      createdBy: principal.userId,
    });
    const discard = () =>
      this.deps.files
        .discardTableSnapshot({ orgId, namespaceId, filePublicId: file.filePublicId })
        .catch((error: unknown) => {
          this.deps.logger?.warn({ err: error, filePublicId: file.filePublicId }, "query snapshot discard failed");
        });

    let saved: QuerySavedResult;
    try {
      saved = await withTransaction(this.deps.db, async (trx): Promise<QuerySavedResult> => {
        const inserted = await this.repository.insertSavedResult(trx, {
          publicId: createId(),
          orgId,
          namespaceId,
          runId: run.id,
          fileId: file.fileId,
          title,
          schema: { columns },
          rowCount: rows.length,
          status: "active",
          createdBy: principal.userId,
        });
        await this.record(trx, inserted, run.publicId, title, rows.length, sensitivity);
        return inserted;
      });
    } catch (error) {
      await discard();
      throw error;
    }

    const catalog = this.deps.catalog;
    if (catalog === undefined) {
      return {
        savedResult: saved,
        runPublicId: run.publicId,
        filePublicId: file.filePublicId,
        assetPublicId: null,
      };
    }

    let asset: CatalogAsset | null = null;
    try {
      asset = await catalog.registerAsset({
        orgId,
        namespaceId,
        assetType: "saved_query_result",
        ownerModule: "query",
        ownerKey: saved.publicId,
        displayName: title,
        retentionClass: "saved_query_result",
        sensitivity,
        createdBy: principal.userId,
      });
      await this.linkLineage(catalog, actor, run.sourceIds, asset);
    } catch (error) {
      // R7 compensation order: archive asset, hard-delete saved row, discard file.
      if (asset !== null) {
        await catalog
          .archiveAsset({ orgId, assetPublicId: asset.publicId })
          .catch((warn: unknown) => this.warn({ err: warn }, "query save compensate archive failed"));
      }
      await withTransaction(this.deps.db, (trx) => this.repository.deleteSavedResult(trx, saved.id))
        .catch((warn: unknown) => this.warn({ err: warn }, "query save compensate delete failed"));
      await discard();
      throw error;
    }
    return {
      savedResult: saved,
      runPublicId: run.publicId,
      filePublicId: file.filePublicId,
      assetPublicId: asset.publicId,
    };
  }

  /** saved_from -> query_source asset; queried_from -> underlying owner asset (R7/R13). */
  private async linkLineage(
    catalog: CatalogServicePort,
    actor: QueryActor,
    sourceIds: number[],
    asset: CatalogAsset,
  ): Promise<void> {
    const { orgId, namespaceId } = actor;
    const sources = await this.repository.findSourcesByIds(this.deps.db, {
      orgId,
      namespaceId,
      ids: [...new Set(sourceIds)],
    });
    const linked = new Set<number>();
    for (const source of sources) {
      const sourceAsset = await catalog.findAssetByKey({
        orgId,
        namespaceId,
        assetType: "query_source",
        ownerModule: "query",
        ownerKey: source.publicId,
      });
      if (sourceAsset !== null && sourceAsset.id !== asset.id) {
        await catalog.recordLineage({
          orgId,
          namespaceId,
          fromAssetId: asset.id,
          toAssetId: sourceAsset.id,
          relation: "saved_from",
          detail: { source_kind: source.sourceKind },
          actorType: actor.principal.kind,
          actorId: actor.principal.userId,
        });
      }
      const underlying = await catalog.findAssetByKey({
        orgId,
        namespaceId,
        ownerModule: source.ownerModule,
        ownerKey: source.ownerKey,
      });
      if (
        underlying !== null &&
        underlying.id !== asset.id &&
        underlying.id !== sourceAsset?.id &&
        !linked.has(underlying.id)
      ) {
        linked.add(underlying.id);
        await catalog.recordLineage({
          orgId,
          namespaceId,
          fromAssetId: asset.id,
          toAssetId: underlying.id,
          relation: "queried_from",
          detail: { source_kind: source.sourceKind },
          actorType: actor.principal.kind,
          actorId: actor.principal.userId,
        });
      }
    }
  }

  /** Row + audit + outbox in the save transaction; metadata only, never rows. */
  private async record(
    trx: Trx,
    saved: QuerySavedResult,
    runPublicId: string,
    title: string,
    rowCount: number,
    sensitivity: SensitivityLevel,
  ): Promise<void> {
    await writeAuditLog(trx, {
      orgId: saved.orgId,
      namespaceId: saved.namespaceId,
      actorId: saved.createdBy,
      action: "query.result.saved",
      resourceType: "query_saved_result",
      resourceId: saved.id,
      after: {
        public_id: saved.publicId,
        run_id: runPublicId,
        title,
        row_count: rowCount,
        sensitivity,
        catalog_configured: this.deps.catalog !== undefined,
      },
    });
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: "query.result.saved",
      event_version: 1,
      aggregate_type: "query_saved_result",
      aggregate_id: String(saved.id),
      aggregate_version: 1,
      org_id: String(saved.orgId),
      namespace_id: String(saved.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        saved_result_id: String(saved.id),
        run_id: String(saved.runId),
        row_count: rowCount,
      },
    };
    await this.outbox.append(trx, event);
  }

  private warn(obj: Record<string, unknown>, msg: string): void {
    this.deps.logger?.warn(obj, msg);
  }
}

function positiveInt(value: number, field: string): number {
  if (!Number.isInteger(value) || value <= 0) throw INVALID(`${field} must be a positive integer`);
  return value;
}
