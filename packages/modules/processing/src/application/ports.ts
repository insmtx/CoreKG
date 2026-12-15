import type { Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { ParserName } from "../domain/parser-router.js";
import type { ParsedSheet } from "../domain/excel.js";

export type Trx = Transaction<Database>;

export interface VersionContext {
  versionId: number;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  documentId: number;
  documentPublicId: string;
  versionNo: number;
  storageUri: string;
  mimeType: string;
  parseStatus: "uploaded" | "parsing" | "parsed" | "failed";
  fileName: string;
}

export interface ParseJob {
  id: number;
  publicId: string;
  workerId: string;
  status: "running" | "succeeded";
  payload: {
    documentVersionId: number;
    parser: ParserName;
    runId?: string;
    stepId?: string;
    stepNo?: number;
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
      /** @deprecated use namespaceId */
      spaceId?: number;
    },
    sheets: ParsedSheet[],
  ): Promise<ExcelImportedSheet[]>;
}

export interface ProcessingRepository {
  findVersion(versionId: number): Promise<VersionContext | undefined>;
  markUnsupported(versionId: number, error: string): Promise<void>;
  markParsed(
    trx: Trx,
    input: { versionId: number; irUri: string; parserVersion: string },
  ): Promise<void>;
  markFailed(trx: Trx, versionId: number, error: string): Promise<void>;
  markExcelParsed(trx: Trx, versionId: number, parserVersion: string): Promise<void>;
  findJob(publicId: string): Promise<ParseJob | undefined>;
}
