import type { Transaction } from "kysely";
import type {
  Database,
  ExternalOperationContext,
  ExternalOperationExecuteOptions,
} from "@corekg/framework";
import type { ParserName } from "../domain/parser-router.js";
import type { ParsedSheet } from "../domain/excel.js";

export interface ExternalOperationRunner {
  execute<T>(
    input: ExternalOperationContext,
    action: () => Promise<T>,
    options?: ExternalOperationExecuteOptions,
  ): Promise<T>;
}

export type Trx = Transaction<Database>;

export interface VersionContext {
  versionId: number;
  orgId: number;
  namespaceId: number;
  documentId: number;
  documentPublicId: string;
  versionNo: number;
  storageUri: string;
  irUri: string;
  mimeType: string;
  parseStatus: "uploaded" | "parsing" | "parsed" | "failed";
  fileName: string;
}

export interface ParseJob {
  id: number;
  publicId: string;
  workerId: string;
  status: "running" | "succeeded";
  attempts: number;
  maxAttempts: number;
  payload: {
    documentVersionId: number;
    parser: ParserName;
    runId?: string;
    stepId?: string;
    stepNo?: number;
    attemptNo?: number;
  };
}

export interface ExcelImportedSheet {
  id: number;
  publicId: string;
  name: string;
}

/** Implemented by the document module; keeps sheet storage out of processing. */
export interface ExcelImportPort {
  importSheets(
    trx: Trx,
    version: {
      documentId: number;
      documentVersionId: number;
      orgId: number;
      namespaceId: number;
    },
    sheets: ParsedSheet[],
  ): Promise<ExcelImportedSheet[]>;
}

export interface ProcessingRepository {
  findVersion(versionId: number): Promise<VersionContext | undefined>;
  markParsing(versionId: number): Promise<void>;
  markUnsupported(versionId: number, error: string): Promise<void>;
  markParsed(
    trx: Trx,
    input: { versionId: number; irUri: string; parserVersion: string; pageCount?: number },
  ): Promise<void>;
  markFailed(trx: Trx, versionId: number, error: string): Promise<void>;
  markExcelParsed(
    trx: Trx,
    versionId: number,
    parserVersion: string,
    input?: { irUri?: string; pageCount?: number },
  ): Promise<void>;
  findJob(publicId: string): Promise<ParseJob | undefined>;
}
