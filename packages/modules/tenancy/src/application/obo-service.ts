import { AppError } from "@corekg/framework";
import { LOGIN_WAY } from "../domain/auth.js";
import type { TokenService } from "./ports/credentials.js";
import type { IdentityRepository } from "./ports/identity-repository.js";
import type { LoginSettingRepository } from "./ports/login-setting-repository.js";

const OBO_TTL_SECONDS = 900;
const OBO_AUDIENCE = "kg_open_coze";

export interface OboDeps {
  identity: IdentityRepository;
  loginSettings: LoginSettingRepository;
  tokens: TokenService;
}

export class OboService {
  constructor(private readonly deps: OboDeps) {}

  async issue(input: {
    uinId: number;
    audience?: string;
    scope?: string;
  }): Promise<{ token: string; expiresAt: number }> {
    const audience = input.audience ?? OBO_AUDIENCE;
    if (audience !== OBO_AUDIENCE) {
      throw new AppError("invalid_argument", 400, "invalid_audience");
    }
    const uin = await this.deps.identity.findUinById(input.uinId);
    if (uin === undefined) {
      throw new AppError("not_found", 404, "uin_not_found");
    }
    const jwt = await this.deps.loginSettings.findJwtSetting(uin.issuer);
    if (jwt === undefined) {
      throw new AppError("not_found", 404, "jwt_setting_not_found");
    }
    const now = Math.floor(Date.now() / 1000);
    const exp = now + OBO_TTL_SECONDS;
    return {
      expiresAt: exp,
      token: this.deps.tokens.sign(
        {
          c: uin.id,
          t: now,
          e: exp,
          i: uin.issuer,
          a: "user",
          l: LOGIN_WAY.unknown,
          iat: now,
          exp,
        },
        jwt.secret,
      ),
    };
  }
}
