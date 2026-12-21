import type { StreamingObjectStoragePort } from "@corekg/framework";
import { LocalObjectStorage } from "./local-storage.js";
import { S3ObjectStorage } from "./s3-storage.js";

/**
 * Builds the configured storage driver. Unknown drivers or missing required
 * settings fail at startup instead of on the first upload.
 */
export function createObjectStorage(
  env: NodeJS.ProcessEnv = process.env,
): StreamingObjectStoragePort {
  const driver = env.STORAGE_DRIVER ?? "local";
  if (driver === "local") {
    return new LocalObjectStorage(env.LOCAL_STORAGE_DIR ?? "./data/storage");
  }
  if (driver === "s3") {
    const bucket = env.S3_BUCKET?.trim() ?? "";
    if (bucket === "") {
      throw new Error("S3_BUCKET is required when STORAGE_DRIVER=s3");
    }
    const accessKeyId = env.S3_ACCESS_KEY?.trim() || undefined;
    const secretAccessKey = env.S3_SECRET_KEY?.trim() || undefined;
    return new S3ObjectStorage({
      bucket,
      ...(env.S3_REGION === undefined ? {} : { region: env.S3_REGION }),
      ...(env.S3_ENDPOINT === undefined || env.S3_ENDPOINT === ""
        ? {}
        : { endpoint: env.S3_ENDPOINT }),
      ...(accessKeyId === undefined || secretAccessKey === undefined
        ? {}
        : { accessKeyId, secretAccessKey }),
      forcePathStyle: env.S3_FORCE_PATH_STYLE !== "false",
    });
  }
  throw new Error(`unsupported STORAGE_DRIVER: ${driver}`);
}
