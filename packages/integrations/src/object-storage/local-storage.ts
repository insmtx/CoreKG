import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  ObjectStoragePort,
  PutObjectInput,
  PutObjectResult,
} from "@corekg/framework";

/** Filesystem adapter for local development; signed URLs are plain file URLs. */
export class LocalObjectStorage implements ObjectStoragePort {
  private readonly root: string;

  constructor(directory: string) {
    this.root = resolve(directory);
  }

  async put(input: PutObjectInput): Promise<PutObjectResult> {
    const path = this.pathOf(input.key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, input.body);
    return { uri: pathToFileURL(path).toString(), size: input.body.byteLength };
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.pathOf(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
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
}
