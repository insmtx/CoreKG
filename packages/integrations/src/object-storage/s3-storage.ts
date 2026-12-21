import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Readable } from "node:stream";
import type {
  ByteRange,
  ObjectStream,
  ObjectStoragePort,
  PutObjectInput,
  PutObjectResult,
  PutStreamInput,
  StreamingObjectStoragePort,
} from "@corekg/framework";

export interface S3ObjectStorageOptions {
  bucket: string;
  region?: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
}

/** S3 / MinIO adapter. Keys are stored as-is; bucket owns the namespace. */
export class S3ObjectStorage implements ObjectStoragePort, StreamingObjectStoragePort {
  private readonly client: S3Client;

  constructor(private readonly options: S3ObjectStorageOptions) {
    this.client = new S3Client({
      region: options.region ?? "us-east-1",
      ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
      ...(options.forcePathStyle === undefined ? {} : { forcePathStyle: options.forcePathStyle }),
      ...(options.accessKeyId === undefined
        ? {}
        : {
            credentials: {
              accessKeyId: options.accessKeyId,
              secretAccessKey: options.secretAccessKey ?? "",
            },
          }),
    });
  }

  async put(input: PutObjectInput): Promise<PutObjectResult> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
      }),
    );
    return {
      uri: `s3://${this.options.bucket}/${input.key}`,
      size: input.body.byteLength,
    };
  }

  async putStream(input: PutStreamInput): Promise<PutObjectResult> {
    let size = 0;
    const counting = async function* (): AsyncGenerator<Uint8Array> {
      for await (const chunk of input.body) {
        size += chunk.byteLength;
        yield chunk;
      }
    };
    // S3 PutObject is atomic: a failed upload leaves no partial object and a
    // DeleteObject here would destroy a valid prior object at the same key.
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: input.key,
        Body: Readable.from(counting()),
        ContentType: input.contentType,
        ...(input.contentLength === undefined ? {} : { ContentLength: input.contentLength }),
      }),
    );
    return { uri: `s3://${this.options.bucket}/${input.key}`, size };
  }

  async open(key: string, range?: ByteRange): Promise<ObjectStream> {
    const info = await this.stat(key);
    if (range === undefined) {
      return this.download(key, undefined, info.size, info.contentType);
    }
    const start = range.start;
    const end = Math.min(range.end ?? info.size - 1, info.size - 1);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      start >= info.size
    ) {
      throw new Error("invalid_range");
    }
    const stream = await this.download(key, { start, end }, end - start + 1, info.contentType);
    return { ...stream, range: { start, end, total: info.size } };
  }

  async stat(key: string): Promise<{ size: number; contentType: string }> {
    const head = await this.client.send(
      new HeadObjectCommand({ Bucket: this.options.bucket, Key: key }),
    );
    return {
      size: head.ContentLength ?? 0,
      contentType: head.ContentType ?? "application/octet-stream",
    };
  }

  private async download(
    key: string,
    byteRange: { start: number; end: number } | undefined,
    size: number,
    contentType: string,
  ): Promise<ObjectStream> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.options.bucket,
        Key: key,
        ...(byteRange === undefined ? {} : { Range: `bytes=${byteRange.start}-${byteRange.end}` }),
      }),
    );
    if (result.Body === undefined) {
      throw new Error(`empty object body: ${key}`);
    }
    return {
      body: result.Body as unknown as AsyncIterable<Uint8Array>,
      contentType,
      size,
    };
  }

  async get(key: string): Promise<Buffer> {
    const result = await this.client.send(
      new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
    );
    if (result.Body === undefined) {
      throw new Error(`empty object body: ${key}`);
    }
    return Buffer.from(await result.Body.transformToByteArray());
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }),
    );
  }

  keyOf(uri: string): string {
    const prefix = `s3://${this.options.bucket}/`;
    if (!uri.startsWith(prefix) || uri.length === prefix.length) {
      throw new Error(`uri does not belong to bucket ${this.options.bucket}: ${uri}`);
    }
    return uri.slice(prefix.length);
  }

  async signedUrl(key: string, expiresSeconds: number): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
      { expiresIn: expiresSeconds },
    );
  }
}
