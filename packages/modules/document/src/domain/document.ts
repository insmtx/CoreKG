import { basename } from "node:path";

export type DocumentStatus = "active" | "deleted";
export type ParseStatus = "uploaded" | "parsing" | "parsed" | "failed";
export type IndexStatus = "pending" | "indexing" | "indexed" | "failed";
export type VersionStatus = "active" | "superseded" | "invalid";
export type ContentKind = "text" | "excel";

export interface Document {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  sourceId: number | null;
  title: string;
  mimeType: string;
  currentVersionId: number | null;
  status: DocumentStatus;
  deletedAt: Date | null;
  createdAt: Date;
}

export interface DocumentVersion {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  documentId: number;
  versionNo: number;
  contentHash: string;
  size: number;
  mimeType: string;
  storageUri: string;
  irUri: string;
  parserVersion: string;
  contentKind: ContentKind;
  parseStatus: ParseStatus;
  indexStatus: IndexStatus;
  indexError: string;
  status: VersionStatus;
  parseError: string;
  createdAt: Date;
}

export interface DocumentNode {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  documentId: number | null;
  parentId: number | null;
  name: string;
  isDir: boolean;
  sort: number;
  deletedAt: Date | null;
  createdAt: Date;
}

const HOUR_MS = 60 * 60 * 1000;

/** Parsing may only move forward: a finished or failed version is never reparsed in place. */
export function canMarkParsed(from: ParseStatus): boolean {
  return from === "uploaded" || from === "parsing";
}

/** A version becomes current only after indexing; a superseded/invalid version never returns. */
export function canSwitchCurrent(version: {
  indexStatus: IndexStatus;
  status: VersionStatus;
}): boolean {
  return version.indexStatus === "indexed" && version.status === "active";
}

export function isPurgeable(
  deletedAt: Date | null,
  now: Date,
  minAgeHours = 24,
): boolean {
  if (deletedAt === null) {
    return false;
  }
  return now.getTime() - deletedAt.getTime() >= minAgeHours * HOUR_MS;
}

/** Versions are append-only: the next number is one past the largest existing. */
export function nextVersionNo(existing: readonly number[]): number {
  return existing.reduce((max, value) => Math.max(max, value), 0) + 1;
}

/**
 * Object key for a stored version. Only the base name is kept so a crafted
 * file name cannot escape the document prefix.
 */
export function storageKeyOf(input: {
  orgId: number;
  namespaceId?: number;
  /** @deprecated use namespaceId */
  spaceId?: number;
  documentKey: number | string;
  versionNo: number;
  fileName: string;
}): string {
  const name = safeFileName(input.fileName);
  const namespaceId = input.namespaceId ?? input.spaceId;
  return `org/${input.orgId}/space/${namespaceId}/documents/${input.documentKey}/v${input.versionNo}/${name}`;
}

function safeFileName(fileName: string): string {
  const name = basename(fileName.replaceAll("\\", "/")).replaceAll("\0", "").trim();
  if (name === "" || name === "." || name === "..") {
    return "file";
  }
  return name.slice(0, 200);
}
