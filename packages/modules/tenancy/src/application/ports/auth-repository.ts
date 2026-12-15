import type { Id } from "@corekg/shared";
import type {
  ApiKey,
  CliSession,
  OAuthState,
  PendingRegistration,
  Principal,
} from "../../domain/auth.js";

/** Login session state: API keys, refresh tokens, OTPs, OAuth and CLI handshakes. */
export interface AuthRepository {
  findPrincipalByKeyHash(keyHash: string): Promise<Principal | undefined>;
  /** JWT path: UIN -> active employee -> active org. */
  findPrincipalByUinId(uinId: Id): Promise<Principal | undefined>;
  createApiKey(input: {
    orgId: Id;
    userId: Id;
    uinId: Id;
    name: string;
    plaintext: string;
    expiresAt?: Date;
  }): Promise<ApiKey>;
  listApiKeys(orgId: Id): Promise<ApiKey[]>;
  disableApiKey(orgId: Id, publicId: string): Promise<boolean>;
  upsertRefreshToken(userId: Id, tokenHash: string, expiresAt: Date): Promise<void>;
  consumeRefreshToken(userId: Id, tokenHash: string): Promise<boolean>;
  hasRefreshToken(userId: Id, tokenHash: string): Promise<boolean>;
  insertVerificationCode(input: {
    scene: string;
    channel: "email" | "phone";
    identifier: string;
    codeHash: string;
    expiresAt: Date;
  }): Promise<void>;
  consumeVerificationCode(input: {
    scene: string;
    channel: "email" | "phone";
    identifier: string;
    codeHash: string;
  }): Promise<boolean>;
  incrementAttempt(key: string, windowSeconds: number): Promise<number>;
  resetAttempt(key: string): Promise<void>;
  createPendingRegistration(input: {
    tokenHash: string;
    provider: string;
    profile: unknown;
    issuer: string;
    expiresAt: Date;
  }): Promise<void>;
  consumePendingRegistration(tokenHash: string): Promise<PendingRegistration | undefined>;
  createOAuthState(input: {
    stateHash: string;
    provider: string;
    domainName: string;
    redirectUri: string;
    expiresAt: Date;
  }): Promise<void>;
  consumeOAuthState(stateHash: string): Promise<OAuthState | undefined>;
  createCliSession(input: {
    deviceCodeHash: string;
    userCode: string;
    expiresAt: Date;
  }): Promise<void>;
  findCliSessionByDeviceCode(hash: string): Promise<CliSession | undefined>;
  findCliSessionByUserCode(userCode: string): Promise<CliSession | undefined>;
  approveCliSession(
    userCode: string,
    userId: Id,
    apiKeyId: Id,
    apiKeyPlaintext: string,
  ): Promise<void>;
  denyCliSession(userCode: string, userId: Id): Promise<void>;
  takeApprovedCliKey(deviceCodeHash: string): Promise<string | undefined>;
}
