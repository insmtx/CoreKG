import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat as fsStat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  ByteRange,
  ObjectStream,
  ObjectStoragePort,
  PutObjectInput,
  PutObjectResult,
  PutStreamInput,
  StreamingObjectStoragePort,
} from "@corekg/framework";

/** Filesystem adapter for local development; signed URLs are plain file URLs. */
export class LocalObjectStorage implements ObjectStoragePort, StreamingObjectStoragePort {
  private readonly root: string;

  constructor(directory: string) {
    this.root = resolve(directory);
  }

  async put(input: PutObjectInput): Promise<PutObjectResult> {
    const path = this.pathOf(input.key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, input.body);
    await writeFile(this.metaPath(path), JSON.stringify({ contentType: input.contentType }));
    return { uri: pathToFileURL(path).toString(), size: input.body.byteLength };
  }

  async putStream(input: PutStreamInput): Promise<PutObjectResult> {
    const path = this.pathOf(input.key);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    let size = 0;
    const counting = async function* (): AsyncGenerator<Uint8Array> {
      for await (const chunk of input.body) {
        size += chunk.byteLength;
        yield chunk;
      }
    };
    try {
      await pipeline(counting(), createWriteStream(tmp));
      await rename(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    await writeFile(this.metaPath(path), JSON.stringify({ contentType: input.contentType }));
    return { uri: pathToFileURL(path).toString(), size };
  }

  async open(key: string, range?: ByteRange): Promise<ObjectStream> {
    const path = this.pathOf(key);
    const { size: total, contentType } = await this.stat(key);
    if (range === undefined) {
      return { body: createReadStream(path), contentType, size: total };
    }
    const start = range.start;
    const end = Math.min(range.end ?? total - 1, total - 1);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      start >= total
    ) {
      throw new Error("invalid_range");
    }
    return {
      body: createReadStream(path, { start, end }),
      contentType,
      size: end - start + 1,
      range: { start, end, total },
    };
  }

  async stat(key: string): Promise<{ size: number; contentType: string }> {
    const path = this.pathOf(key);
    const info = await fsStat(path);
    return { size: info.size, contentType: await this.contentTypeOf(path) };
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.pathOf(key));
  }

  async delete(key: string): Promise<void> {
    const path = this.pathOf(key);
    await rm(path, { force: true });
    await rm(this.metaPath(path), { force: true });
  }

  async signedUrl(key: string): Promise<string> {
    return pathToFileURL(this.pathOf(key)).toString();
  }

  keyOf(uri: string): string {
    const path = fileURLToPath(uri);
    const key = relative(this.root, path);
    if (key === "" || key.startsWith("..") || isAbsolute(key)) {
      throw new Error(`uri is outside storage root: ${uri}`);
    }
    return key.split(sep).join("/");
  }

  private pathOf(key: string): string {
    const path = resolve(this.root, key);
    if (key.length === 0 || (path !== this.root && !path.startsWith(this.root + sep))) {
      throw new Error(`object key escapes storage root: ${key}`);
    }
    return path;
  }

  // shortcut: contentType lives in a sidecar file; switch to a real metadata
  // store if local driver objects ever move wholesale to S3-compatible storage.
  private metaPath(path: string): string {
    return `${path}.corekg-meta.json`;
  }

  private async contentTypeOf(path: string): Promise<string> {
    try {
      const parsed = JSON.parse(await readFile(this.metaPath(path), "utf8")) as {
        contentType?: unknown;
      };
      return typeof parsed.contentType === "string" ? parsed.contentType : "application/octet-stream";
    } catch {
      return "application/octet-stream";
    }
  }
}
