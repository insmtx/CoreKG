export interface PutObjectInput {
  key: string;
  body: Buffer;
  contentType: string;
}

export interface PutObjectResult {
  /** Driver-specific locator stored on business rows; never a public URL. */
  uri: string;
  size: number;
}

/** Object storage port. Business code stores the uri, never the bytes. */
export interface ObjectStoragePort {
  put(input: PutObjectInput): Promise<PutObjectResult>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  signedUrl(key: string, expiresSeconds: number): Promise<string>;
  /** Recovers the storage key from a uri this driver returned from `put`. */
  keyOf(uri: string): string;
}
