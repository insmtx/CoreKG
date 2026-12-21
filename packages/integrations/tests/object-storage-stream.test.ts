import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { StreamingObjectStoragePort } from "@corekg/framework";
import { LocalObjectStorage } from "../src/object-storage/local-storage.js";
import { S3ObjectStorage } from "../src/object-storage/s3-storage.js";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "corekg-stream-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function collect(body: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function chunks(...parts: string[]): AsyncGenerator<Uint8Array> {
  return (async function* () {
    for (const part of parts) {
      yield Buffer.from(part);
    }
  })();
}

describe("local streaming object storage", () => {
  it("putStream writes multiple chunks and stat reports size and contentType", async () => {
    const storage: StreamingObjectStoragePort = new LocalObjectStorage(await tempDir());

    const stored = await storage.putStream({
      key: "media/big.bin",
      body: chunks("ab", "cd", "efg"),
      contentType: "application/octet-stream",
    });

    expect(stored.size).toBe(7);
    const info = await storage.stat("media/big.bin");
    expect(info.size).toBe(7);
    expect(info.contentType).toBe("application/octet-stream");
  });

  it("open without a range reads back the original bytes", async () => {
    const storage = new LocalObjectStorage(await tempDir());
    const body = Buffer.from("hello streaming world");
    await storage.putStream({ key: "a.txt", body: chunks(body.toString()), contentType: "text/plain" });

    const stream = await storage.open("a.txt");
    expect(await collect(stream.body)).toEqual(body);
    expect(stream.contentType).toBe("text/plain");
    expect(stream.size).toBe(body.byteLength);
    expect(stream.range).toBeUndefined();
  });

  it("open with a range returns only the [start..end] bytes and range metadata", async () => {
    const storage = new LocalObjectStorage(await tempDir());
    await storage.putStream({ key: "r.bin", body: chunks("abcdefghij"), contentType: "x" });

    const stream = await storage.open("r.bin", { start: 2, end: 4 });
    expect(await collect(stream.body)).toEqual(Buffer.from("cde"));
    expect(stream.range).toEqual({ start: 2, end: 4, total: 10 });
  });

  it("open clamps an oversized end to the last byte", async () => {
    const storage = new LocalObjectStorage(await tempDir());
    await storage.putStream({ key: "c.bin", body: chunks("abcdef"), contentType: "x" });

    const stream = await storage.open("c.bin", { start: 4, end: 99 });
    expect(await collect(stream.body)).toEqual(Buffer.from("ef"));
    expect(stream.range).toEqual({ start: 4, end: 5, total: 6 });
  });

  it("open rejects start > end or start >= size with invalid_range", async () => {
    const storage = new LocalObjectStorage(await tempDir());
    await storage.putStream({ key: "v.bin", body: chunks("abcdef"), contentType: "x" });

    await expect(storage.open("v.bin", { start: 4, end: 2 })).rejects.toThrow("invalid_range");
    await expect(storage.open("v.bin", { start: 6 })).rejects.toThrow("invalid_range");
    await expect(storage.open("v.bin", { start: -1 })).rejects.toThrow("invalid_range");
  });

  it("a failing source stream leaves no object and no temp file behind", async () => {
    const dir = await tempDir();
    const storage = new LocalObjectStorage(dir);
    const broken = (async function* (): AsyncGenerator<Uint8Array> {
      yield Buffer.from("partial");
      throw new Error("source exploded");
    })();

    await expect(
      storage.putStream({ key: "broken.bin", body: broken, contentType: "x" }),
    ).rejects.toThrow("source exploded");

    await expect(storage.stat("broken.bin")).rejects.toThrow();
    await expect(storage.get("broken.bin")).rejects.toThrow();
    await expect(storage.open("broken.bin")).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("s3 putStream failure path (stubbed client)", () => {
  it("does not delete the target key when an upload fails", async () => {
    const storage = new S3ObjectStorage({ bucket: "test-bucket" });
    const sentCommands: unknown[] = [];
    const internalClient = (storage as unknown as { client: { send: (cmd: unknown) => Promise<unknown> } })
      .client;
    internalClient.send = async (command: unknown) => {
      sentCommands.push(command);
      if (command instanceof PutObjectCommand) {
        throw new Error("upload rejected by s3");
      }
      return {};
    };

    const body = (async function* (): AsyncGenerator<Uint8Array> {
      yield Buffer.from("data");
    })();

    await expect(
      storage.putStream({ key: "docs/a.bin", body, contentType: "application/octet-stream" }),
    ).rejects.toThrow("upload rejected by s3");
    expect(sentCommands.some((c) => c instanceof PutObjectCommand)).toBe(true);
    expect(sentCommands.some((c) => c instanceof DeleteObjectCommand)).toBe(false);
  });
});
