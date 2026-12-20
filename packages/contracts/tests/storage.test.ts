import { describe, expect, it } from "vitest";
import {
  DERIVATIVE_KINDS,
  MEDIA_KINDS,
  mediaDerivativeResponseSchema,
  storageFileListResponseSchema,
  storageFileResponseSchema,
  storageUploadQuerySchema,
} from "../src/index.js";

const file = {
  id: "abc123def456",
  filename: "a.bin",
  mime_type: "application/octet-stream",
  media_kind: "other",
  size_bytes: 12,
  sensitivity: "internal",
  status: "active",
  created_at: "2026-12-20T00:00:00.000Z",
};

describe("storage contracts", () => {
  it("mirrors the domain enums", () => {
    expect(MEDIA_KINDS).toEqual([
      "text",
      "table",
      "image",
      "audio",
      "video",
      "archive",
      "other",
    ]);
    expect(DERIVATIVE_KINDS).toEqual([
      "thumbnail",
      "transcode",
      "preview",
      "ocr_text",
      "other",
    ]);
  });

  it("never exposes the object locator in public schemas", () => {
    for (const schema of [storageFileResponseSchema, mediaDerivativeResponseSchema]) {
      expect(Object.keys(schema.shape)).not.toContain("storage_uri");
      expect(Object.keys(schema.shape)).not.toContain("storageUri");
    }
  });

  it("validates upload queries and rejects bad enums", () => {
    expect(
      storageUploadQuerySchema.safeParse({
        purpose: "source",
        media_kind: "image",
        sensitivity: "confidential",
        retention_class: "generic_file",
      }).success,
    ).toBe(true);
    expect(storageUploadQuerySchema.safeParse({ purpose: "p", media_kind: "text" }).success).toBe(
      true,
    );
    expect(storageUploadQuerySchema.safeParse({ media_kind: "text" }).success).toBe(false);
    expect(storageUploadQuerySchema.safeParse({ purpose: "p" }).success).toBe(false);
    expect(storageUploadQuerySchema.safeParse({ purpose: "", media_kind: "text" }).success).toBe(
      false,
    );
    expect(
      storageUploadQuerySchema.safeParse({ purpose: "p", media_kind: "banana" }).success,
    ).toBe(false);
    expect(
      storageUploadQuerySchema.safeParse({
        purpose: "p",
        media_kind: "text",
        sensitivity: "secret",
      }).success,
    ).toBe(false);
    expect(
      storageUploadQuerySchema.safeParse({
        purpose: "p",
        media_kind: "text",
        retention_class: "forever",
      }).success,
    ).toBe(false);
  });

  it("validates file responses and rejects unknown/uri fields", () => {
    expect(storageFileResponseSchema.safeParse(file).success).toBe(true);
    expect(storageFileResponseSchema.safeParse({ ...file, storage_uri: "file:///x" }).success).toBe(
      false,
    );
    expect(storageFileResponseSchema.safeParse({ ...file, storageUri: "storage://x" }).success).toBe(
      false,
    );
    expect(storageFileResponseSchema.safeParse({ ...file, status: "unknown" }).success).toBe(false);
    expect(storageFileResponseSchema.safeParse({ ...file, sensitivity: "secret" }).success).toBe(
      false,
    );
    const withoutId = { ...file, id: undefined };
    expect(storageFileResponseSchema.safeParse(withoutId).success).toBe(false);
    expect(storageFileResponseSchema.safeParse({ ...file, size_bytes: -1 }).success).toBe(false);
  });

  it("validates list responses", () => {
    expect(storageFileListResponseSchema.safeParse({ items: [file], limit: 50, offset: 0 }).success).toBe(
      true,
    );
    expect(storageFileListResponseSchema.safeParse({ items: [], limit: 1, offset: 0 }).success).toBe(
      true,
    );
    expect(storageFileListResponseSchema.safeParse({ items: [], limit: 0, offset: 0 }).success).toBe(
      false,
    );
    expect(storageFileListResponseSchema.safeParse({ items: [{ ...file, url: "storage://x" }], limit: 1, offset: 0 }).success).toBe(
      false,
    );
    expect(storageFileListResponseSchema.safeParse({ items: [file], offset: 0 }).success).toBe(
      false,
    );
  });

  it("validates derivative responses", () => {
    const derivative = {
      id: "der123abc456",
      file_id: "abc123def456",
      derivative_kind: "thumbnail",
      mime_type: "image/png",
      size_bytes: 64,
      sensitivity: "confidential",
      status: "active",
      created_at: "2026-12-20T00:00:00.000Z",
    };
    expect(mediaDerivativeResponseSchema.safeParse(derivative).success).toBe(true);
    expect(mediaDerivativeResponseSchema.safeParse({ ...derivative, mime_type: null }).success).toBe(
      true,
    );
    expect(
      mediaDerivativeResponseSchema.safeParse({ ...derivative, storage_uri: "file:///x" }).success,
    ).toBe(false);
    expect(
      mediaDerivativeResponseSchema.safeParse({ ...derivative, derivative_kind: "gif" }).success,
    ).toBe(false);
  });
});
