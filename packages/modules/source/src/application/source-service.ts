import { AppError, allowAllPluginGate, createId } from "@corekg/framework";
import {
  SOURCE_TYPES,
  SYNC_MODES,
  configSecretError,
  sourcePluginKey,
  type Source,
  type SourceType,
  type SyncMode,
  type SyncRecord,
} from "../domain/source.js";
import type { SourceConnector, SourceRepository, SourceServiceDeps } from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("source_not_found", 404, "source_not_found");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const CONFLICT = (message: string): AppError => new AppError("source_conflict", 409, message);

export const SYNC_QUEUE = "source_sync";
export const SYNC_JOB_TYPE = "source.sync";

export interface CreateSourceValues {
  namespaceId?: number;
  sourceType: string;
  name: string;
  config: unknown;
  syncMode?: string;
  scheduleCron?: string;
}

export interface UpdateSourceValues {
  name?: string;
  config?: unknown;
  syncMode?: string;
  scheduleCron?: string;
  status?: string;
}

export class SourceService {
  constructor(private readonly deps: SourceServiceDeps) {}

  private async requireEnabled(namespaceId: number, type: SourceType): Promise<void> {
    await (this.deps.gate ?? allowAllPluginGate).requireEnabled(namespaceId, sourcePluginKey(type));
  }

  async create(actor: {
    orgId: number;
    userId: number;
    namespaceId?: number;
    values: CreateSourceValues;
  }): Promise<Source> {
    const { values } = actor;
    const namespaceId =
      actor.namespaceId ?? values.namespaceId;
    if (namespaceId === undefined) {
      throw INVALID("namespace_id_required");
    }
    const sourceType = this.sourceTypeOf(values.sourceType);
    await this.requireEnabled(namespaceId, sourceType);
    const connector = this.connectorOf(sourceType);
    const name = this.nameOf(values.name);
    const config = values.config ?? {};
    this.validateConfig(connector, config);
    const syncMode = this.syncModeOf(values.syncMode);
    const scheduleCron = values.scheduleCron?.trim() ?? "";
    if (syncMode === "schedule" && scheduleCron === "") {
      throw INVALID("schedule_cron_required");
    }
    return this.deps.repository.create({
      publicId: createId(),
      orgId: actor.orgId,
      namespaceId,
      sourceType,
      name,
      config,
      syncMode,
      scheduleCron,
      createdBy: actor.userId,
    });
  }

  async list(namespaceId: number): Promise<Source[]> {
    return this.deps.repository.list(namespaceId);
  }

  async get(orgId: number, publicId: string): Promise<Source> {
    const source = await this.deps.repository.findByPublicId(orgId, publicId);
    if (source === undefined || source.status === "deleted") {
      throw NOT_FOUND();
    }
    return source;
  }

  async update(
    orgId: number,
    publicId: string,
    values: UpdateSourceValues,
  ): Promise<Source> {
    const source = await this.get(orgId, publicId);
    await this.requireEnabled(source.namespaceId, source.sourceType);
    const change: Parameters<SourceRepository["update"]>[1] = {};
    if (values.name !== undefined) {
      change.name = this.nameOf(values.name);
    }
    if (values.config !== undefined) {
      this.validateConfig(this.connectorOf(source.sourceType), values.config);
      change.config = values.config;
    }
    if (values.syncMode !== undefined) {
      change.syncMode = this.syncModeOf(values.syncMode);
    }
    if (values.scheduleCron !== undefined) {
      change.scheduleCron = values.scheduleCron.trim();
    }
    if (values.status !== undefined) {
      if (values.status !== "active" && values.status !== "disabled") {
        throw INVALID("invalid_status");
      }
      change.status = values.status;
    }
    if (
      (change.syncMode ?? source.syncMode) === "schedule" &&
      (change.scheduleCron ?? source.scheduleCron) === ""
    ) {
      throw INVALID("schedule_cron_required");
    }
    const updated = await this.deps.repository.update(source.id, change);
    if (updated === undefined) {
      throw NOT_FOUND();
    }
    return updated;
  }

  async softDelete(orgId: number, publicId: string): Promise<void> {
    const source = await this.get(orgId, publicId);
    await this.requireEnabled(source.namespaceId, source.sourceType);
    await this.deps.repository.softDelete(source.id);
  }

  async sync(
    orgId: number,
    publicId: string,
  ): Promise<{ record: SyncRecord; jobId: number }> {
    const source = await this.get(orgId, publicId);
    if (source.status !== "active") {
      throw CONFLICT("source_disabled");
    }
    await this.requireEnabled(source.namespaceId, source.sourceType);
    const connector = this.connectorOf(source.sourceType);
    if (source.sourceType === "file") {
      throw INVALID("file_sources_have_nothing_to_sync");
    }
    connector.validateConfig(source.config);
    const cursorBefore = await this.deps.repository.getCursor(source.id);
    const record = await this.deps.repository.createSyncRecord({
      publicId: createId(),
      orgId: source.orgId,
      namespaceId: source.namespaceId,
      sourceId: source.id,
      mode: "manual",
      cursorBefore,
    });
    const submitted = await this.deps.jobs.submit({
      queue: SYNC_QUEUE,
      jobType: SYNC_JOB_TYPE,
      orgId: source.orgId,
      namespaceId: source.namespaceId,
      idempotencyKey: `source_sync:${record.id}`,
      payload: { syncRecordId: record.id },
      maxAttempts: 3,
    });
    await this.deps.repository.attachJob(record.id, submitted.job.id);
    await this.deps.repository.setSyncState(source.id, "syncing");
    return { record: { ...record, jobId: submitted.job.id }, jobId: submitted.job.id };
  }

  private sourceTypeOf(value: string): SourceType {
    if (!(SOURCE_TYPES as readonly string[]).includes(value)) {
      throw INVALID("invalid_source_type");
    }
    return value as SourceType;
  }

  private syncModeOf(value: string | undefined): SyncMode {
    const mode = value ?? "manual";
    if (!(SYNC_MODES as readonly string[]).includes(mode)) {
      throw INVALID("invalid_sync_mode");
    }
    return mode as SyncMode;
  }

  private nameOf(value: string): string {
    const name = value.trim();
    if (name === "" || name.length > 128) {
      throw INVALID("invalid_name");
    }
    return name;
  }

  private connectorOf(type: SourceType): SourceConnector {
    const connector = this.deps.connectors.get(type);
    if (connector === undefined) {
      throw INVALID(`unsupported_source_type:${type}`);
    }
    return connector;
  }

  private validateConfig(connector: SourceConnector, config: unknown): void {
    const secretError = configSecretError(config);
    if (secretError !== undefined) {
      throw INVALID(secretError);
    }
    try {
      connector.validateConfig(config);
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw INVALID(error instanceof Error ? error.message : "invalid_config");
    }
  }
}
