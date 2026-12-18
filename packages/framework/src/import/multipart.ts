import "@fastify/multipart";
import type { FastifyRequest } from "fastify";
import { AppError } from "../errors/app-error.js";
import { IMPORT_MAX_FILE_BYTES } from "./limits.js";

export interface ReadImportMultipartOptions {
  errorPrefix?: string;
  maxFileBytes?: number;
}

export interface ImportMultipartResult {
  file: { name: string; mimeType: string; body: Buffer };
  fields: Record<string, string>;
}

function isFileTooLarge(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const record = error as { code?: unknown; statusCode?: unknown };
  return record.code === "FST_REQ_FILE_TOO_LARGE" || record.statusCode === 413;
}

export async function readImportMultipart(
  request: FastifyRequest,
  options: ReadImportMultipartOptions = {},
): Promise<ImportMultipartResult> {
  const prefix = options.errorPrefix ?? "import";
  const maxFileBytes = options.maxFileBytes ?? IMPORT_MAX_FILE_BYTES;
  const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
  const tooLarge = (): AppError => invalid(`${prefix}_file_too_large`);
  const fields: Record<string, string> = {};
  let file: { name: string; mimeType: string; body: Buffer } | undefined;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      if (file !== undefined) {
        throw invalid("multiple_files");
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of part.file) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          size += buffer.length;
          if (size > maxFileBytes) {
            throw tooLarge();
          }
          chunks.push(buffer);
        }
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (isFileTooLarge(error)) {
          throw tooLarge();
        }
        throw error;
      }
      if (part.file.truncated) {
        throw tooLarge();
      }
      file = { name: part.filename, mimeType: part.mimetype, body: Buffer.concat(chunks) };
    } else {
      fields[part.fieldname] = String(part.value);
    }
  }
  if (file === undefined) {
    throw invalid("file_required");
  }
  return { file, fields };
}
