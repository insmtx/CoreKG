import type { ObjectStoragePort, PutObjectResult } from "./object-storage.js";

export interface PutStreamInput {
  key: string;
  body: AsyncIterable<Uint8Array>;
  contentType: string;
  contentLength?: number;
}

export interface ByteRange {
  start: number;
  end?: number;
}

export interface ObjectStream {
  body: AsyncIterable<Uint8Array>;
  contentType: string;
  size: number;
  range?: { start: number; end: number; total: number };
}

/** Streaming object storage port for media, large files, ranged downloads. */
export interface StreamingObjectStoragePort extends ObjectStoragePort {
  putStream(input: PutStreamInput): Promise<PutObjectResult>;
  open(key: string, range?: ByteRange): Promise<ObjectStream>;
  stat(key: string): Promise<{ size: number; contentType: string }>;
}
