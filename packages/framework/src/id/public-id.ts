import { randomInt } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_LENGTH = 12;
const ID_PATTERN = /^[0-9A-Za-z]{12}$/;

/** Public-facing id: 12 base62 chars. Internal keys stay bigint. */
export function createId(): string {
  let id = "";
  for (let i = 0; i < ID_LENGTH; i += 1) {
    id += BASE62.charAt(randomInt(0, BASE62.length));
  }
  return id;
}

export function isPublicId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/**
 * Runs an insert that returns undefined when its public_id collided
 * (`on conflict (public_id) do nothing`). Retrying this way stays safe inside
 * a transaction, unlike retrying a raised unique violation.
 */
export async function withPublicIdRetry<T>(
  insert: (publicId: string) => Promise<T | undefined>,
  attempts = 3,
): Promise<T> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = await insert(createId());
    if (result !== undefined) {
      return result;
    }
  }
  throw new Error(`failed to allocate a unique public id after ${attempts} attempts`);
}
