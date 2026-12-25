import {
  AppError,
  ExternalOperationService,
  createId,
  externalRequestHash,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type JobQueue,
  type ObjectStoragePort,
  type OutboxWriter,
} from "@corekg/framework";
import type { DocumentIr, EventEnvelope, EventType } from "@corekg/contracts";
import { validateIr } from "./ir-validator.js";
import {
  createParserResolver,
  type ParserExecution,
  type ParserName,
  type ParserResolver,
} from "../domain/parser-router.js";
import type { ParsedSheet } from "../domain/excel.js";
import { buildExcelIr } from "../domain/excel-ir.js";
import type {
  ExcelImportPort,
  ExternalOperationRunner,
  ParseJob,
  ProcessingRepository,
  VersionContext,
} from "./ports.js";

export const PARSE_QUEUE = "parse";
export const PARSE_JOB_TYPE = "document.parse";
export const PARSE_EXCEL_QUEUE = "parse_excel";
export const PARSE_EXCEL_JOB_TYPE = "document.parse_excel";
export const PARSE_DOCUMENT_QUEUE = "parse_document";
export const PARSE_DOCUMENT_JOB_TYPE = "document.parse_document";
const DEFAULT_LEASE_MS = 30 * 60 * 1000;
export const PARSER_ROUTER_VERSION = "1.0.0";

export interface ParsePipelineMeta {
  runId: string;
  stepId: string;
  stepNo: number;
  attemptNo: number;
  chain?: readonly ParserName[];
}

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
  parserResolver?: ParserResolver;
  externalOperations?: ExternalOperationRunner;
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
  private readonly parserResolver: ParserResolver;
  private readonly externalOperations: ExternalOperationRunner;

  constructor(private readonly deps: ParseServiceDeps) {
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.parserResolver = deps.parserResolver ?? createParserResolver();
    this.externalOperations =
      deps.externalOperations ?? new ExternalOperationService({ db: deps.db });
  }

  async enqueue(input: {
    orgId: number;
    namespaceId?: number;
    versionId: number;
    mimeType: string;
    fileName: string;
    pipeline: ParsePipelineMeta;
  }): Promise<{
    enqueued: boolean;
    parser?: ParserName;
    error?: string;
    jobPublicId?: string;
  }> {
    const namespaceId = input.namespaceId;
    if (namespaceId === undefined) {
      throw new AppError("invalid_argument", 400, "namespace_id_required");
    }
    const attemptNo = positiveIntOf(input.pipeline.attemptNo);
    if (attemptNo === undefined) {
      throw new AppError("invalid_argument", 400, "attempt_no_required");
    }
    const version = await this.deps.repository.findVersion(input.versionId);
    if (version === undefined) {
      throw NOT_FOUND("version_not_found");
    }
    const resolved = this.parserResolver.resolve({
      mimeType: input.mimeType,
      fileName: input.fileName,
    });
    if ("unsupported" in resolved) {
      const error = `unsupported ${resolved.unsupported}`;
      await this.deps.repository.markUnsupported(input.versionId, error);
      return { enqueued: false, error };
    }
    const route = resolved.name;
    const pipeline = input.pipeline;
    if (pipeline.chain !== undefined && !pipeline.chain.includes(route)) {
      const error = `unsupported parser for chain: ${route}`;
      await this.deps.repository.markUnsupported(input.versionId, error);
      return { enqueued: false, error };
    }
    const [queue, jobType] = queueFor(resolved.execution);
    const result = await this.deps.jobs.submit({
      queue,
      jobType,
      orgId: input.orgId,
      namespaceId,
      idempotencyKey: `parse:${pipeline.runId}:${pipeline.stepNo}:${attemptNo}`,
      payload: {
        documentVersionId: input.versionId,
        parser: route,
        runId: pipeline.runId,
        stepId: pipeline.stepId,
        stepNo: pipeline.stepNo,
        attemptNo,
      },
      maxAttempts: 3,
    });
    return { enqueued: result.created, parser: route, jobPublicId: result.job.publicId };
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
      await this.deps.repository.markParsing(version.versionId);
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

  /** Stores a parser-produced asset (e.g. a figure image) under the version. */
  async storeAsset(input: {
    versionId: number;
    fileName: string;
    mimeType: string;
    body: Buffer;
  }): Promise<{ uri: string }> {
    const version = await this.deps.repository.findVersion(input.versionId);
    if (version === undefined) {
      throw NOT_FOUND("version_not_found");
    }
    if (input.body.byteLength === 0) {
      throw new AppError("invalid_argument", 400, "asset_body_required");
    }
    const name = safeAssetPath(input.fileName);
    const key = `org/${version.orgId}/space/${version.namespaceId}/documents/${version.documentPublicId}/v${version.versionNo}/assets/${name}`;
    const contentType = input.mimeType === "" ? "application/octet-stream" : input.mimeType;
    const bodyHash = externalRequestHash({
      body: input.body.toString("base64"),
      contentType,
    });
    const stored = await this.externalOperations.execute(
      {
        orgId: version.orgId,
        namespaceId: version.namespaceId,
        operationType: "object_storage.put",
        operationKey: `parse:asset:${version.versionId}:${key}:${bodyHash}`,
        requestHash: bodyHash,
      },
      () =>
        this.deps.storage.put({
          key,
          body: input.body,
          contentType,
        }),
    );
    return { uri: stored.uri };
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
    const irUri = await this.writeIr(version, documentIr, job.payload);
    await withTransaction(this.deps.db, async (trx) => {
      await this.deps.repository.markParsed(trx, {
        versionId: version.versionId,
        irUri,
        parserVersion: `${documentIr.metadata.parser}@${documentIr.metadata.parser_version}`,
        pageCount:
          documentIr.metadata.page_count > 0
            ? documentIr.metadata.page_count
            : documentIr.blocks.length > 0
              ? 1
              : 0,
      });
      await this.outbox.append(trx, {
        event_id: createId(),
        event_type: "document.parsed",
        event_version: 1,
        aggregate_type: "document",
        aggregate_id: String(version.documentId),
        aggregate_version: version.versionNo,
        org_id: String(version.orgId),
        namespace_id: String(version.namespaceId),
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
        },
      });
      await this.appendPipelineStep(trx, version, job.payload, "pipeline.step.completed", {
        artifacts: [
          {
            key: "ir",
            type: "corekg.document.ir",
            schema_version: "1.0",
            cardinality: "one",
            value: {
              ir_uri: irUri,
              ir_version: documentIr.ir_version,
              parser: documentIr.metadata.parser,
              version_id: String(version.versionId),
              document_version_id: String(version.versionId),
              block_count: documentIr.blocks.length,
            },
          },
        ],
      });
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
    const documentIr = buildExcelIr({
      documentVersionId: version.versionId,
      fileName: version.fileName,
      sheets,
    });
    const irUri = await this.writeIr(version, documentIr, job.payload);
    await withTransaction(this.deps.db, async (trx) => {
      const imported = await importer.importSheets(
        trx,
        {
          documentId: version.documentId,
          documentVersionId: version.versionId,
          orgId: version.orgId,
          namespaceId: version.namespaceId,
        },
        sheets,
      );
      await this.deps.repository.markExcelParsed(trx, version.versionId, "excel@1.1.0", {
        irUri,
        pageCount: documentIr.metadata.page_count,
      });
      await this.outbox.append(trx, {
        event_id: createId(),
        event_type: "document.parsed",
        event_version: 1,
        aggregate_type: "document",
        aggregate_id: String(version.documentId),
        aggregate_version: version.versionNo,
        org_id: String(version.orgId),
        namespace_id: String(version.namespaceId),
        occurred_at: new Date().toISOString(),
        trace_id: createId(),
        payload: {
          document_id: String(version.documentId),
          version_id: String(version.versionId),
          kind: "excel",
          ir_uri: irUri,
          ir_version: documentIr.ir_version,
          parser: documentIr.metadata.parser,
          partial: documentIr.metadata.partial,
          block_count: documentIr.blocks.length,
          sheets: imported.map((sheet) => ({
            id: String(sheet.id),
            name: sheet.name,
          })),
        },
      });
      await this.appendPipelineStep(trx, version, job.payload, "pipeline.step.completed", {
        artifacts: [
          {
            key: "ir",
            type: "corekg.document.ir",
            schema_version: "1.0",
            cardinality: "one",
            value: {
              ir_uri: irUri,
              ir_version: documentIr.ir_version,
              parser: documentIr.metadata.parser,
              version_id: String(version.versionId),
              document_version_id: String(version.versionId),
              kind: "excel",
              sheets: imported.map((sheet) => ({ id: String(sheet.id), name: sheet.name })),
            },
          },
        ],
      });
    });
    await this.deps.jobs.succeed(job.id, workerId);
  }

  async fail(taskId: string, workerId: string, error: string): Promise<void> {
    const job = await this.taskOf(taskId, workerId);
    const version = await this.deps.repository.findVersion(job.payload.documentVersionId);
    const message = error.trim() === "" ? "parse failed" : error;
    const terminal = job.attempts >= job.maxAttempts;
    if (version !== undefined && version.parseStatus !== "parsed") {
      await withTransaction(this.deps.db, async (trx) => {
        await this.deps.repository.markFailed(trx, version.versionId, message);
        if (!terminal) {
          return;
        }
        await this.outbox.append(trx, {
          event_id: createId(),
          event_type: "document.parsed_failed",
          event_version: 1,
          aggregate_type: "document",
          aggregate_id: String(version.documentId),
          aggregate_version: version.versionNo,
          org_id: String(version.orgId),
          namespace_id: String(version.namespaceId),
          occurred_at: new Date().toISOString(),
          trace_id: createId(),
          payload: {
            document_id: String(version.documentId),
            version_id: String(version.versionId),
            error: message,
          },
        });
        await this.appendPipelineStep(trx, version, job.payload, "pipeline.step.failed", {
          error: message,
          retryable: false,
        });
      });
    }
    if (terminal) {
      await this.deps.jobs.fail(job.id, message, workerId);
      return;
    }
    const backoffMs = Math.min(60_000, 1_000 * 2 ** Math.max(0, job.attempts - 1));
    await this.deps.jobs.retry(job.id, message, backoffMs, workerId);
  }

  private async appendPipelineStep(
    trx: Parameters<Parameters<typeof withTransaction>[1]>[0],
    version: VersionContext,
    payload: ParseJob["payload"],
    eventType: Extract<EventType, "pipeline.step.completed" | "pipeline.step.failed">,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const runId = idOf(payload.runId);
    const stepId = idOf(payload.stepId);
    const stepNo = payload.stepNo;
    if (runId === undefined || stepId === undefined || !Number.isInteger(stepNo) || (stepNo as number) <= 0) {
      return;
    }
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: "pipeline_step",
      aggregate_id: stepId,
      aggregate_version: 1,
      org_id: String(version.orgId),
      namespace_id: String(version.namespaceId),
      occurred_at: new Date().toISOString(),
      trace_id: createId(),
      payload: {
        run_id: runId,
        step_id: stepId,
        step_no: stepNo as number,
        attempt_no: positiveIntOf(payload.attemptNo) ?? 1,
        ...(eventType === "pipeline.step.completed"
          ? { plugin: "parser-router", plugin_version: PARSER_ROUTER_VERSION }
          : {}),
        ...extra,
      },
    };
    await this.outbox.append(trx, event);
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

  private async writeIr(
    version: VersionContext,
    ir: DocumentIr,
    payload: ParseJob["payload"],
  ): Promise<string> {
    const key = `org/${version.orgId}/space/${version.namespaceId}/documents/${version.documentPublicId}/v${version.versionNo}/ir.json`;
    const runId = idOf(payload.runId) ?? "manual";
    const stepId = idOf(payload.stepId) ?? "0";
    const attemptNo = positiveIntOf(payload.attemptNo) ?? 1;
    const body = JSON.stringify(ir);
    const requestHash = externalRequestHash({
      kind: "ir",
      orgId: version.orgId,
      namespaceId: version.namespaceId,
      versionId: version.versionId,
      versionNo: version.versionNo,
      body,
    });
    const stored = await this.externalOperations.execute(
      {
        orgId: version.orgId,
        namespaceId: version.namespaceId,
        ...(numericIdOf(payload.runId) === undefined
          ? {}
          : { pipelineRunId: numericIdOf(payload.runId) as number }),
        ...(numericIdOf(payload.stepId) === undefined
          ? {}
          : { stepId: numericIdOf(payload.stepId) as number }),
        operationType: "object_storage.put",
        operationKey: `parse:ir:${version.versionId}:${runId}:${stepId}:${attemptNo}`,
        requestHash,
      },
      () =>
        this.deps.storage.put({
          key,
          body: Buffer.from(body),
          contentType: "application/json",
        }),
    );
    return stored.uri;
  }
}

function queueFor(
  execution: ParserExecution,
): [string, string] {
  if (execution === "excel") {
    return [PARSE_EXCEL_QUEUE, PARSE_EXCEL_JOB_TYPE];
  }
  if (execution === "document") {
    return [PARSE_DOCUMENT_QUEUE, PARSE_DOCUMENT_JOB_TYPE];
  }
  return [PARSE_QUEUE, PARSE_JOB_TYPE];
}

function positiveIntOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function idOf(value: unknown): string | undefined {
  if (typeof value === "string" && value !== "") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function numericIdOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value) && Number(value) > 0) {
    return Number(value);
  }
  return undefined;
}

function safeAssetPath(fileName: string): string {
  const parts = String(fileName || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part !== "" && part !== "." && part !== "..")
    .map((part) => part.replace(/[^A-Za-z0-9._-]/g, "_"))
    .filter((part) => part !== "");
  const joined = parts.join("/").slice(0, 240);
  return joined === "" ? `asset-${Date.now()}` : joined;
}
