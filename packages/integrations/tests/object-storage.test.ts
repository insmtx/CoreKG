import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ObjectStoragePort } from "@corekg/framework";
import { LocalObjectStorage } from "../src/object-storage/local-storage.js";
import { S3ObjectStorage } from "../src/object-storage/s3-storage.js";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "corekg-storage-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("local object storage", () => {
  it("round-trips an object and reports its uri and size", async () => {
    const storage: ObjectStoragePort = new LocalObjectStorage(await tempDir());
    const body = Buffer.from("hello");

    const stored = await storage.put({ key: "docs/a.txt", body, contentType: "text/plain" });
    expect(stored.size).toBe(5);
    expect(stored.uri).toContain("docs/a.txt");
    expect(storage.keyOf(stored.uri)).toBe("docs/a.txt");
    expect(await storage.get("docs/a.txt")).toEqual(body);
    expect(await storage.signedUrl("docs/a.txt", 60)).toContain("docs/a.txt");

    await storage.delete("docs/a.txt");
    await expect(storage.get("docs/a.txt")).rejects.toThrow();
  });

  it("recovers keys and rejects uris outside the root", async () => {
    const storage = new LocalObjectStorage(await tempDir());
    expect(() => storage.keyOf("file:///etc/passwd")).toThrow(/outside storage root/);
  });

  it("treats deleting a missing object as success", async () => {
    const storage = new LocalObjectStorage(await tempDir());
    await expect(storage.delete("missing.txt")).resolves.toBeUndefined();
  });

  it("rejects keys that escape the storage root", async () => {
    const storage = new LocalObjectStorage(await tempDir());
    await expect(
      storage.put({ key: "../escape.txt", body: Buffer.from("x"), contentType: "text/plain" }),
    ).rejects.toThrow(/escapes/);
    await expect(storage.get("/etc/passwd")).rejects.toThrow(/escapes/);
  });
});

const s3Endpoint = process.env.S3_ENDPOINT;
const s3Bucket = process.env.S3_BUCKET;

describe.skipIf(!s3Endpoint || !s3Bucket)("s3 object storage", () => {
  function storage(): S3ObjectStorage {
    return new S3ObjectStorage({
      endpoint: s3Endpoint as string,
      bucket: s3Bucket as string,
      region: process.env.S3_REGION ?? "us-east-1",
      forcePathStyle: true,
      ...(process.env.S3_ACCESS_KEY === undefined
        ? {}
        : { accessKeyId: process.env.S3_ACCESS_KEY }),
      ...(process.env.S3_SECRET_KEY === undefined
        ? {}
        : { secretAccessKey: process.env.S3_SECRET_KEY }),
    });
  }

  it("round-trips an object", async () => {
    const client = storage();
    const key = `tests/${Date.now()}.txt`;
    const body = Buffer.from("hello s3");
    try {
      const stored = await client.put({ key, body, contentType: "text/plain" });
      expect(stored.uri).toBe(`s3://${s3Bucket}/${key}`);
      expect(stored.size).toBe(8);
      expect(await client.get(key)).toEqual(body);
      expect(await client.signedUrl(key, 60)).toContain(key);
    } finally {
      await client.delete(key);
    }
  });
});
