import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "@corekg/framework";

interface ServiceIdentity {
  service: string;
  iat: number;
  exp: number;
}

/** Verifies `X-Knowledge-Identity: base64url(payload).hex-hmac-sha256`. */
export function verifyServiceIdentity(header: string | undefined, secret: string): void {
  if (header === undefined) {
    throw new AppError("unauthenticated", 401, "missing_service_identity");
  }
  const [encoded, signature] = header.split(".");
  if (encoded === undefined || signature === undefined) {
    throw new AppError("unauthenticated", 401, "invalid_service_identity");
  }
  const expected = createHmac("sha256", secret).update(encoded).digest("hex");
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(signature);
  if (
    expectedBuffer.length !== actualBuffer.length ||
    !timingSafeEqual(expectedBuffer, actualBuffer)
  ) {
    throw new AppError("unauthenticated", 401, "invalid_service_identity");
  }

  let identity: ServiceIdentity;
  try {
    identity = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as ServiceIdentity;
  } catch {
    throw new AppError("unauthenticated", 401, "invalid_service_identity");
  }
  const now = Math.floor(Date.now() / 1000);
  if (
    typeof identity.service !== "string" ||
    !Number.isInteger(identity.iat) ||
    !Number.isInteger(identity.exp) ||
    identity.exp - identity.iat > 300 ||
    identity.iat > now ||
    identity.exp <= now
  ) {
    throw new AppError("unauthenticated", 401, "invalid_service_identity");
  }
}
