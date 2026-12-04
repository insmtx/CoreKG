import { randomBytes, randomInt } from "node:crypto";
import type { TokenService } from "../application/ports/credentials.js";
import { hashToken } from "../domain/auth.js";
import { signJwt, verifyJwt } from "./jwt-signer.js";

export { hashToken };

const REFRESH_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function generateOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hashOtp(code: string): string {
  return hashToken(code);
}

export function generateRefreshToken(): string {
  let token = "";
  for (let i = 0; i < 16; i += 1) {
    token += REFRESH_ALPHABET.charAt(randomInt(0, REFRESH_ALPHABET.length));
  }
  return token;
}

export function generateApiKey(): string {
  return `yg-${randomBytes(16).toString("hex")}`;
}

export const authTokens: TokenService = {
  sign: signJwt,
  verify: verifyJwt,
  generateRefreshToken,
  hashToken,
  generateCode: generateOtp,
  hashCode: hashOtp,
  generateApiKey,
};
