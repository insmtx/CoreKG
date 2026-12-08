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
import type { ParsedSheet } from "../domain/excel.js";
import type {
  ExcelImportPort,
  ParseJob,
  ProcessingRepository,
  Trx,
  VersionContext,
} from "./ports.js";

export const PARSE_QUEUE = "parse";
export const PARSE_JOB_TYPE = "document.parse";
export const PARSE_EXCEL_QUEUE = "parse_excel";
export const PARSE_EXCEL_JOB_TYPE = "document.parse_excel";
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
  excelImporter?: ExcelImportPort;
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
    runId?: number;
    stepId?: number;
    stepNo?: number;
    /** Pre-validated route; skips the mime lookup when the caller already routed. */
    parser?: ParserName;
  }): Promise<{ enqueued: boolean; parser?: ParserName; error?: string }> {
    const version = await this.deps.repository.findVersion(input.versionId);
    if (version === undefined) {
      throw NOT_FOUND("version_not_found");
    }
    const route =
      input.parser ?? routeParser({ mimeType: input.mimeType, fileName: input.fileName });
    if (typeof route === "object") {
      const error = `unsupported ${route.unsupported}`;
      await this.deps.repository.markUnsupported(input.versionId, error);
      return { enqueued: false, error };
    }
    const isExcel = route === "excel";
    const result = await this.deps.jobs.submit({
      queue: isExcel ? PARSE_EXCEL_QUEUE : PARSE_QUEUE,
      jobType: isExcel ? PARSE_EXCEL_JOB_TYPE : PARSE_JOB_TYPE,
      orgId: input.orgId,
      spaceId: input.spaceId,
      idempotencyKey: `parse:${input.versionId}`,
      payload: {
        documentVersionId: input.versionId,
        parser: route,
        runId: input.runId,
        stepId: input.stepId,
        stepNo: input.stepNo,
      },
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
          kind: "text",
          ir_uri: irUri,
          ir_version: documentIr.ir_version,
          parser: documentIr.metadata.parser,
          partial: documentIr.metadata.partial,
          block_count: documentIr.blocks.length,
          ...this.stepCoords(job),
        },
      });
      await this.appendStepEvent(trx, job, version, { type: "completed", outputs: {} });
    });
    await this.deps.jobs.succeed(job.id, workerId);
  }

  async completeExcel(
    taskId: string,
    workerId: string,
    sheets: ParsedSheet[],
  ): Promise<void> {
    const job = await this.taskOf(taskId, workerId);
    const version = await this.deps.repository.findVersion(job.payload.documentVersionId);
    if (version === undefined) {
      throw NOT_FOUND("version_not_found");
    }
    if (version.parseStatus === "parsed") {
      await this.deps.jobs.succeed(job.id, workerId);
      return;
    }
    const importer = this.deps.excelImporter;
    if (importer === undefined) {
      throw new AppError("internal_error", 500, "excel_importer_missing");
    }
    await withTransaction(this.deps.db, async (trx) => {
      const imported = await importer.importSheets(
        trx,
        {
          documentId: version.documentId,
          documentVersionId: version.versionId,
          orgId: version.orgId,
          spaceId: version.spaceId,
        },
        sheets,
      );
      await this.deps.repository.markExcelParsed(trx, version.versionId, "excel@1");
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
          kind: "excel",
          sheets: imported.map((sheet) => ({
            id: String(sheet.id),
            name: sheet.name,
          })),
          ...this.stepCoords(job),
        },
      });
      await this.appendStepEvent(trx, job, version, { type: "completed", outputs: {} });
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
            ...this.stepCoords(job),
          },
        });
        await this.appendStepEvent(trx, job, version, { type: "failed", error: message });
      });
    }
    await this.deps.jobs.fail(job.id, message, workerId);
  }

  /**
   * Pipeline-managed parses also emit `pipeline.step.completed`; the passage consumer
   * uses `run_id` to skip the legacy index job and let the pipeline index step own it.
   * Requires the same three coords as the step event, so "skip legacy index" means
   * exactly "the pipeline owns this step".
   */
  private stepCoords(job: ParseJob): { run_id: string; step_no: number } | Record<string, never> {
    const { runId, stepId, stepNo } = job.payload;
    return runId === undefined || stepId === undefined || stepNo === undefined
      ? {}
      : { run_id: String(runId), step_no: stepNo };
  }

  /** Same transaction as the document event so the pipeline ledger cannot drift from it. */
  private async appendStepEvent(
    trx: Trx,
    job: ParseJob,
    version: VersionContext,
    event: { type: "completed"; outputs: Record<string, unknown> } | { type: "failed"; error: string },
  ): Promise<void> {
    const { runId, stepId, stepNo } = job.payload;
    if (runId === undefined || stepId === undefined || stepNo === undefined) {
      return;
    }
    await this.outbox.append(trx, {
      event_id: createId(),
      event_type: event.type === "completed" ? "pipeline.step.completed" : "pipeline.step.failed",
      event_version: 1,
      aggregate_type: "pipeline_step",
      aggregate_id: String(stepId),
      aggregate_version: 1,
      org_id: String(version.orgId),
      space_id: String(version.spaceId),
      occurred_at: new Date().toISOString(),
      trace_id: createId(),
      payload:
        event.type === "completed"
          ? { run_id: String(runId), step_no: stepNo, outputs: event.outputs }
          : { run_id: String(runId), step_no: stepNo, error: event.error, retryable: false },
    });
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
