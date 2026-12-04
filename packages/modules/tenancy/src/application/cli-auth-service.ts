import { AppError } from "@corekg/framework";
import type { Principal } from "../domain/auth.js";
import type { AuthRepository } from "./ports/auth-repository.js";
import type { TokenService } from "./ports/credentials.js";

const CLI_TTL_SECONDS = 600;
const POLL_INTERVAL_SECONDS = 2;

export interface CliAuthDeps {
  authRepository: AuthRepository;
  tokens: TokenService;
}

export class CliAuthService {
  constructor(private readonly deps: CliAuthDeps) {}

  async start(): Promise<{
    deviceCode: string;
    userCode: string;
    expiresIn: number;
    interval: number;
  }> {
    const deviceCode = this.deps.tokens.generateRefreshToken();
    const userCode = this.deps.tokens.generateRefreshToken().slice(0, 8).toUpperCase();
    await this.deps.authRepository.createCliSession({
      deviceCodeHash: this.deps.tokens.hashToken(deviceCode),
      userCode,
      expiresAt: new Date(Date.now() + CLI_TTL_SECONDS * 1000),
    });
    return {
      deviceCode,
      userCode,
      expiresIn: CLI_TTL_SECONDS,
      interval: POLL_INTERVAL_SECONDS,
    };
  }

  async poll(
    deviceCode: string,
  ): Promise<{ status: "pending" | "approved" | "denied"; apiKey?: string }> {
    const hash = this.deps.tokens.hashToken(deviceCode);
    const session = await this.deps.authRepository.findCliSessionByDeviceCode(hash);
    if (session === undefined) {
      return { status: "denied" };
    }
    if (session.status === "pending") {
      return { status: "pending" };
    }
    if (session.status !== "approved") {
      return { status: "denied" };
    }
    const apiKey = await this.deps.authRepository.takeApprovedCliKey(hash);
    return apiKey === undefined ? { status: "denied" } : { status: "approved", apiKey };
  }

  async approve(principal: Principal, userCode: string): Promise<void> {
    const session = await this.requirePending(userCode);
    const apiKey = this.deps.tokens.generateApiKey();
    const row = await this.deps.authRepository.createApiKey({
      orgId: principal.orgId,
      userId: principal.userId,
      uinId: principal.uinId,
      name: `cli-${session.userCode}`,
      plaintext: apiKey,
    });
    await this.deps.authRepository.approveCliSession(
      userCode,
      principal.userId,
      row.id,
      apiKey,
    );
  }

  async deny(principal: Principal, userCode: string): Promise<void> {
    await this.requirePending(userCode);
    await this.deps.authRepository.denyCliSession(userCode, principal.userId);
  }

  private async requirePending(userCode: string) {
    const session = await this.deps.authRepository.findCliSessionByUserCode(userCode);
    if (session === undefined || session.status !== "pending") {
      throw new AppError("not_found", 404, "cli_session_not_found");
    }
    return session;
  }
}
