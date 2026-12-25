import { createHmac, timingSafeEqual } from "node:crypto";
import type { JwtClaims } from "../domain/auth.js";

const HEADER = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function signJwt(claims: JwtClaims, secret: string): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${HEADER}.${payload}.${sign(`${HEADER}.${payload}`, secret)}`;
}

/**
 * Legacy-compatible HS256 verification: resolve the secret by the unverified
 * `i` claim, verify the signature, then enforce `a`, `e === exp` and expiry.
 */
export async function verifyJwt(
  token: string,
  secretFor: (issuer: string) => Promise<string | undefined>,
): Promise<JwtClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("malformed token");
  }
  const [header, payload, signature] = parts as [string, string, string];
  const parsedHeader = JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as {
    alg?: string;
  };
  if (parsedHeader.alg !== "HS256") {
    throw new Error("unsupported algorithm");
  }
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JwtClaims;
  if (typeof claims.i !== "string") {
    throw new Error("unknown issuer");
  }
  const secret = await secretFor(claims.i);
  if (secret === undefined) {
    throw new Error("unknown issuer");
  }

  const expected = Buffer.from(sign(`${header}.${payload}`, secret));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error("invalid signature");
  }

  if (claims.a !== "user") {
    throw new Error("invalid audience");
  }
  if (claims.e !== claims.exp) {
    throw new Error("expired: e and exp disagree");
  }
  const now = Math.floor(Date.now() / 1000);
  if (claims.e <= now || claims.exp <= now) {
    throw new Error("expired token");
  }
  return claims;
}
