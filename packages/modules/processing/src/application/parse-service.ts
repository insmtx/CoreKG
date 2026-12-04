import {
  AppError,
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type JobQueue,
  type ObjectStoragePort,
  type OutboxWriter,
} from "@corekg/framework";
import type { DocumentIr } from "@corekg/contracts";
import { validateIr } from "./ir-validator.js";
import { routeParser, type ParserName } from "../domain/parser-router.js";
import type {
  ParseJob,
  ProcessingRepository,
  VersionContext,
} from "./ports.js";

export const PARSE_QUEUE = "parse";
export const PARSE_JOB_TYPE = "document.parse";
const DEFAULT_LEASE_MS = 30 * 60 * 1000;

export interface ParseServiceDeps {
  db: Db;
  jobs: JobQueue;
  storage: ObjectStoragePort;
  repository: ProcessingRepository;
  /** Prefix the Python worker appends the task path to, e.g. http://corekg:8080 */
  internalBaseUrl: string;
  outbox?: OutboxWriter;
  leaseMs?: number;
}

export interface ParseTask {
  taskId: string;
  versionId: number;
  documentId: number;
  parser: ParserName;
  fileName: string;
  mimeType: string;
  downloadUrl: string;
}

const NOT_FOUND = (message: string): AppError =>
  new AppError("not_found", 404, message);

export class ParseService {
  private readonly outbox: OutboxWriter;

  constructor(private readonly deps: ParseServiceDeps) {
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
  }

  async enqueue(input: {
    orgId: number;
    spaceId: number;
    versionId: number;
    mimeType: string;
    fileName: string;
  }): Promise<{ enqueued: boolean; parser?: ParserName; error?: string }> {
    const version = await this.deps.repository.findVersion(input.versionId);
    if (version === undefined) {
      throw NOT_FOUND("version_not_found");
    }
    const route = routeParser({ mimeType: input.mimeType, fileName: input.fileName });
    if (typeof route === "object") {
      const error = `unsupported ${route.unsupported}`;
      await this.deps.repository.markUnsupported(input.versionId, error);
      return { enqueued: false, error };
    }
    const result = await this.deps.jobs.submit({
      queue: PARSE_QUEUE,
      jobType: PARSE_JOB_TYPE,
      orgId: input.orgId,
      spaceId: input.spaceId,
      idempotencyKey: `parse:${input.versionId}`,
      payload: { documentVersionId: input.versionId, parser: route },
      maxAttempts: 5,
    });
    return { enqueued: result.created, parser: route };
  }

  async claim(input: { workerId: string; limit: number }): Promise<ParseTask[]> {
    const jobs = await this.deps.jobs.claim({
      queues: [PARSE_QUEUE],
      workerId: input.workerId,
      limit: input.limit,
      leaseMs: this.deps.leaseMs ?? DEFAULT_LEASE_MS,
    });
    const tasks: ParseTask[] = [];
    for (const job of jobs) {
      const payload = job.payload as { documentVersionId?: number; parser?: ParserName };
      const version =
        payload.documentVersionId === undefined
          ? undefined
          : await this.deps.repository.findVersion(payload.documentVersionId);
      if (version === undefined || payload.parser === undefined) {
        await this.deps.jobs.fail(job.id, "version_not_found", input.workerId);
        continue;
      }
      tasks.push({
        taskId: job.publicId,
        versionId: version.versionId,
        documentId: version.documentId,
        parser: payload.parser,
        fileName: version.fileName,
        mimeType: version.mimeType,
        downloadUrl: `${this.deps.internalBaseUrl.replace(/\/$/, "")}/internal/v3/pipeline/tasks/${job.publicId}/source?worker_id=${encodeURIComponent(input.workerId)}`,
      });
    }
    return tasks;
  }

  async source(
    taskId: string,
    workerId: string,
  ): Promise<{ bytes: Buffer; fileName: string; mimeType: string }> {
    const version = await this.versionOfTask(taskId, workerId);
    const uri = version.storageUri;
    if (uri === "") {
      throw NOT_FOUND("source_missing");
    }
    const bytes = await this.deps.storage.get(this.deps.storage.keyOf(uri));
    return { bytes, fileName: version.fileName, mimeType: version.mimeType };
  }

  async complete(taskId: string, workerId: string, ir: unknown): Promise<void> {
    const job = await this.taskOf(taskId, workerId);
    const version = await this.deps.repository.findVersion(job.payload.documentVersionId);
    if (version === undefined) {
      throw NOT_FOUND("version_not_found");
    }
    if (version.parseStatus === "parsed") {
      await this.deps.jobs.succeed(job.id, workerId);
      return;
    }
    const documentIr: DocumentIr = validateIr(ir);
    if (documentIr.document_version_id !== version.versionId) {
      throw new AppError("invalid_ir", 422, "document_version_mismatch");
    }
    const irUri = await this.writeIr(version, documentIr);
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.markParsed(trx, {
        versionId: version.versionId,
        irUri,
        parserVersion: `${documentIr.metadata.parser}@${documentIr.metadata.parser_version}`,
      });
      await this.outbox.append(trx, {
        event_id: createId(),
        event_type: "document.parsed",
        event_version: 1,
        aggregate_type: "document",
        aggregate_id: String(version.documentId),
        aggregate_version: version.versionNo,
        org_id: String(version.orgId),
        space_id: String(version.spaceId),
        occurred_at: new Date().toISOString(),
        trace_id: createId(),
        payload: {
          document_id: String(version.documentId),
          version_id: String(version.versionId),
          ir_uri: irUri,
          ir_version: documentIr.ir_version,
          parser: documentIr.metadata.parser,
          partial: documentIr.metadata.partial,
          block_count: documentIr.blocks.length,
        },
      });
    });
    await this.deps.jobs.succeed(job.id, workerId);
  }

  async fail(taskId: string, workerId: string, error: string): Promise<void> {
    const job = await this.taskOf(taskId, workerId);
    const version = await this.deps.repository.findVersion(job.payload.documentVersionId);
    const message = error.trim() === "" ? "parse failed" : error;
    if (version !== undefined && version.parseStatus !== "parsed") {
      await withTransaction(this.deps.db, async (trx) => {
        await this.deps.repository.markFailed(trx, version.versionId, message);
        await this.outbox.append(trx, {
          event_id: createId(),
          event_type: "document.parsed_failed",
          event_version: 1,
          aggregate_type: "document",
          aggregate_id: String(version.documentId),
          aggregate_version: version.versionNo,
          org_id: String(version.orgId),
          space_id: String(version.spaceId),
          occurred_at: new Date().toISOString(),
          trace_id: createId(),
          payload: {
            document_id: String(version.documentId),
            version_id: String(version.versionId),
            error: message,
          },
        });
      });
    }
    await this.deps.jobs.fail(job.id, message, workerId);
  }

  private async versionOfTask(taskId: string, workerId: string): Promise<VersionContext> {
    const job = await this.taskOf(taskId, workerId);
    const version = await this.deps.repository.findVersion(job.payload.documentVersionId);
    if (version === undefined) {
      throw NOT_FOUND("version_not_found");
    }
    return version;
  }

  private async taskOf(taskId: string, workerId: string): Promise<ParseJob> {
    const job = await this.deps.repository.findJob(taskId);
    // A succeeded job keeps its id only for the worker's lost-response retry;
    // the lease owner is gone, so the task id is the proof of ownership there.
    const owned = job?.status === "succeeded" || job?.workerId === workerId;
    if (job === undefined || !owned) {
      throw NOT_FOUND("task_not_found");
    }
    return job;
  }

  private async writeIr(version: VersionContext, ir: DocumentIr): Promise<string> {
    const key = `org/${version.orgId}/space/${version.spaceId}/documents/${version.documentPublicId}/v${version.versionNo}/ir.json`;
    const stored = await this.deps.storage.put({
      key,
      body: Buffer.from(JSON.stringify(ir)),
      contentType: "application/json",
    });
    return stored.uri;
  }
}
