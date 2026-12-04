import type { JwtClaims } from "../../domain/auth.js";

/** Application-side contract for password hashing; implementations live in infrastructure. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
}

/** Token and verification-code primitives, kept out of the application layer. */
export interface TokenService {
  sign(claims: JwtClaims, secret: string): string;
  verify(token: string, secretFor: (issuer: string) => Promise<string | undefined>): Promise<JwtClaims>;
  generateRefreshToken(): string;
  hashToken(token: string): string;
  generateCode(): string;
  generateApiKey(): string;
  hashCode(code: string): string;
}
