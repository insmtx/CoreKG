import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SecretCipher } from "../application/ports.js";

const PREFIX = "v1.";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * AES-256-GCM with a deployment master key. The master key only comes from the
 * environment; ciphertext carries its version so the scheme can rotate later.
 */
export function createSecretCipher(encodedKey: string | undefined): SecretCipher | undefined {
  if (encodedKey === undefined || encodedKey.trim() === "") {
    return undefined;
  }
  const key = Buffer.from(encodedKey, "base64");
  if (key.length !== 32) {
    throw new Error("MODEL_ENCRYPTION_KEY must be 32 bytes encoded as base64");
  }
  return {
    encrypt(plain: string): string {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      const payload = Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
      return `${PREFIX}${payload}`;
    },
    decrypt(ciphertext: string): string {
      if (!ciphertext.startsWith(PREFIX)) {
        throw new Error("model_secret_ciphertext_invalid");
      }
      const raw = Buffer.from(ciphertext.slice(PREFIX.length), "base64");
      if (raw.length <= IV_BYTES + TAG_BYTES) {
        throw new Error("model_secret_ciphertext_invalid");
      }
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        raw.subarray(0, IV_BYTES),
      );
      decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
      return Buffer.concat([
        decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
        decipher.final(),
      ]).toString("utf8");
    },
  };
}
