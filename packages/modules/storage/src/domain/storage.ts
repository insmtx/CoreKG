import type { SensitivityLevel } from "@corekg/permission";

export type { SensitivityLevel };

export const MEDIA_KINDS = [
  "text",
  "table",
  "image",
  "audio",
  "video",
  "archive",
  "other",
] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export const OWNER_KINDS = ["platform", "plugin"] as const;
export type OwnerKind = (typeof OWNER_KINDS)[number];

export const STORAGE_FILE_STATUSES = ["active", "deleted", "expired"] as const;
export type StorageFileStatus = (typeof STORAGE_FILE_STATUSES)[number];

export const DERIVATIVE_KINDS = ["thumbnail", "transcode", "preview", "ocr_text", "other"] as const;
export type DerivativeKind = (typeof DERIVATIVE_KINDS)[number];

export type DerivativeStatus = "active" | "archived" | "expired" | "deleted";

/** Public view of a stored file: never carries the object locator. */
export interface StorageFile {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  ownerKind: OwnerKind;
  ownerKey: string;
  purpose: string;
  filename: string;
  mimeType: string;
  mediaKind: MediaKind;
  sizeBytes: number;
  sha256: string;
  sensitivity: SensitivityLevel;
  metadata: Record<string, unknown>;
  retentionClass: string;
  expiresAt: Date | null;
  status: StorageFileStatus;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Internal row (repository output, cleanup tasks); `storageUri` never crosses the public boundary. */
export interface StoredFile extends StorageFile {
  storageUri: string;
}

/** Public view of a derivative; sensitivity is inherited from the original file. */
export interface MediaDerivative {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  filePublicId: string;
  derivativeKind: DerivativeKind;
  mimeType: string | null;
  sizeBytes: number;
  sensitivity: SensitivityLevel;
  metadata: Record<string, unknown>;
  status: DerivativeStatus;
  createdAt: Date;
  updatedAt: Date;
}

/** Internal `media_derivatives` row; the table stores no sensitivity column. */
export interface StoredDerivative {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  fileId: number;
  derivativeKind: DerivativeKind;
  storageUri: string;
  mimeType: string | null;
  sizeBytes: number;
  metadata: Record<string, unknown>;
  status: DerivativeStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface FileScope {
  orgId: number;
  namespaceId: number;
  ownerKind?: OwnerKind;
  ownerKey?: string;
}

export interface PutFileInput {
  orgId: number;
  namespaceId: number;
  ownerKind: OwnerKind;
  ownerKey: string;
  purpose: string;
  filename: string;
  contentType: string;
  mediaKind: MediaKind;
  body: AsyncIterable<Uint8Array> | Buffer;
  sensitivity?: SensitivityLevel;
  retentionClass?: string;
  createdBy?: number;
}

export function isMediaKind(value: string): value is MediaKind {
  return (MEDIA_KINDS as readonly string[]).includes(value);
}

export function isDerivativeKind(value: string): value is DerivativeKind {
  return (DERIVATIVE_KINDS as readonly string[]).includes(value);
}

/** Server-generated object key; client-supplied keys are never accepted. */
export function fileObjectKey(input: {
  orgId: number;
  namespaceId: number;
  ownerKind: OwnerKind;
  ownerKey: string;
  purpose: string;
  publicId: string;
  ext: string;
}): string {
  return `org/${input.orgId}/ns/${input.namespaceId}/files/${input.ownerKind}/${input.ownerKey}/${input.purpose}/${input.publicId}${input.ext}`;
}

export function derivativeObjectKey(input: {
  orgId: number;
  namespaceId: number;
  ownerKind: OwnerKind;
  ownerKey: string;
  purpose: string;
  filePublicId: string;
  derivativeKind: DerivativeKind;
  publicId: string;
}): string {
  return `org/${input.orgId}/ns/${input.namespaceId}/files/${input.ownerKind}/${input.ownerKey}/${input.purpose}/${input.filePublicId}/derivatives/${input.derivativeKind}/${input.publicId}`;
}
