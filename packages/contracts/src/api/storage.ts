import { z } from "zod";
import { DATA_CLASSES, SENSITIVITY_LEVELS } from "./catalog.js";

export const MEDIA_KINDS = [
  "text",
  "table",
  "image",
  "audio",
  "video",
  "archive",
  "other",
] as const;

export const DERIVATIVE_KINDS = [
  "thumbnail",
  "transcode",
  "preview",
  "ocr_text",
  "other",
] as const;

export type MediaKind = (typeof MEDIA_KINDS)[number];
export type DerivativeKind = (typeof DERIVATIVE_KINDS)[number];

const mediaKindSchema = z.enum(MEDIA_KINDS);
const sensitivitySchema = z.enum(SENSITIVITY_LEVELS);

/** Query parameters of POST /v3/namespaces/:ns/files (multipart body carries the file only). */
export const storageUploadQuerySchema = z.object({
  purpose: z.string().min(1).max(64),
  media_kind: mediaKindSchema,
  sensitivity: sensitivitySchema.optional(),
  retention_class: z.enum(DATA_CLASSES).optional(),
});

/** Public file row: public id only, strict so storage_uri can never ride along. */
export const storageFileResponseSchema = z
  .object({
    id: z.string(),
    filename: z.string(),
    mime_type: z.string(),
    media_kind: mediaKindSchema,
    size_bytes: z.number().int().nonnegative(),
    sensitivity: sensitivitySchema,
    status: z.enum(["active", "deleted", "expired"]),
    created_at: z.string(),
  })
  .strict();

export const storageFileListResponseSchema = z.object({
  items: z.array(storageFileResponseSchema),
  limit: z.number().int().min(1),
  offset: z.number().int().min(0),
});

export const mediaDerivativeResponseSchema = z
  .object({
    id: z.string(),
    file_id: z.string(),
    derivative_kind: z.enum(DERIVATIVE_KINDS),
    mime_type: z.string().nullable(),
    size_bytes: z.number().int().nonnegative(),
    sensitivity: sensitivitySchema,
    status: z.enum(["active", "archived", "expired", "deleted"]),
    created_at: z.string(),
  })
  .strict();

export type StorageUploadQuery = z.infer<typeof storageUploadQuerySchema>;
export type StorageFileResponse = z.infer<typeof storageFileResponseSchema>;
export type StorageFileListResponse = z.infer<typeof storageFileListResponseSchema>;
export type MediaDerivativeResponse = z.infer<typeof mediaDerivativeResponseSchema>;
