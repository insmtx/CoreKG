import { describe, expect, it } from "vitest";
import type { JwtClaims } from "../src/domain/auth.js";
import { signJwt, verifyJwt } from "../src/infrastructure/jwt-signer.js";
import { hashPassword, verifyPassword } from "../src/infrastructure/password-hasher.js";
import {
  generateApiKey,
  generateOtp,
  generateRefreshToken,
} from "../src/infrastructure/tokens.js";

const now = Math.floor(Date.now() / 1000);

function claims(overrides: Record<string, unknown> = {}): JwtClaims {
  return {
    c: 11,
    t: now,
    e: now + 60,
    i: "corekg",
    a: "user",
    l: 8,
    iat: now,
    exp: now + 60,
    ...overrides,
  } as JwtClaims;
}

function payloadOf(token: string): JwtClaims {
  return JSON.parse(Buffer.from(token.split(".")[1] as string, "base64url").toString("utf8"));
}

describe("password hashing", () => {
  it("verifies the right password and rejects the wrong one", async () => {
    const stored = await hashPassword("correct horse");

    expect(stored).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(stored).not.toContain("correct horse");
    expect(await verifyPassword("correct horse", stored)).toBe(true);
    expect(await verifyPassword("wrong", stored)).toBe(false);
  });

  it("rejects a malformed stored hash instead of throwing", async () => {
    expect(await verifyPassword("x", "plaintext")).toBe(false);
  });
});

describe("jwt signing", () => {
  it("emits the legacy-compatible claim shape plus standard iat/exp", () => {
    const payload = payloadOf(signJwt(claims(), "s1"));

    expect(payload).toMatchObject({ c: 11, i: "corekg", a: "user", l: 8 });
    expect(payload.e).toBe(payload.exp);
    expect(payload.t).toBe(payload.iat);
  });

  it("rejects a tampered or wrong-secret token", async () => {
    const token = signJwt(claims(), "s1");

    await expect(verifyJwt(token, async () => "s2")).rejects.toThrow(/signature/);
    await expect(verifyJwt(`${token}x`, async () => "s1")).rejects.toThrow(/signature/);
  });

  it("rejects a wrong audience", async () => {
    const token = signJwt(claims({ a: "admin" }), "s1");

    await expect(verifyJwt(token, async () => "s1")).rejects.toThrow(/audience/);
  });

  it("rejects when e and exp disagree", async () => {
    const token = signJwt(claims({ e: now - 1, exp: now + 60 }), "s1");

    await expect(verifyJwt(token, async () => "s1")).rejects.toThrow(/exp/);
  });

  it("rejects an expired token", async () => {
    const expired = now - 1;
    const token = signJwt(claims({ t: expired - 60, e: expired, iat: expired - 60, exp: expired }), "s1");

    await expect(verifyJwt(token, async () => "s1")).rejects.toThrow(/expired/);
  });

  it("rejects an unknown issuer and a malformed token", async () => {
    await expect(verifyJwt(signJwt(claims(), "s1"), async () => undefined)).rejects.toThrow(/issuer/);
    await expect(verifyJwt("not-a-jwt", async () => "s1")).rejects.toThrow(/malformed/);
  });
});

describe("Legacy-shaped random tokens", () => {
  it("generates a six digit otp, a 16 char refresh token and a yg- api key", () => {
    expect(generateOtp()).toMatch(/^\d{6}$/);
    expect(generateRefreshToken()).toHaveLength(16);
    expect(generateApiKey()).toMatch(/^yg-[0-9a-f]{32}$/);
  });
});
