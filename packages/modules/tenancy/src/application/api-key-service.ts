import { AppError } from "@corekg/framework";
import type { Principal } from "../domain/auth.js";
import { requireSysAdmin } from "./admin-policy.js";
import type { ApiKeyDto } from "./dto.js";
import type { AuthRepository } from "./ports/auth-repository.js";
import type { TokenService } from "./ports/credentials.js";

export interface ApiKeyDeps {
  auth: AuthRepository;
  tokens: TokenService;
}

export class ApiKeyService {
  constructor(private readonly deps: ApiKeyDeps) {}

  async list(principal: Principal): Promise<ApiKeyDto[]> {
    requireSysAdmin(principal);
    const rows = await this.deps.auth.listApiKeys(principal.orgId);
    return rows.map(toDto);
  }

  async create(
    principal: Principal,
    input: { name: string; expiresAt?: Date },
  ): Promise<{ apiKey: string; dto: ApiKeyDto }> {
    const apiKey = this.deps.tokens.generateApiKey();
    const row = await this.deps.auth.createApiKey({
      orgId: principal.orgId,
      userId: principal.userId,
      uinId: principal.uinId,
      name: input.name,
      plaintext: apiKey,
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
    });
    return { apiKey, dto: toDto(row) };
  }

  async disable(principal: Principal, publicId: string): Promise<void> {
    requireSysAdmin(principal);
    const disabled = await this.deps.auth.disableApiKey(principal.orgId, publicId);
    if (!disabled) {
      throw new AppError("not_found", 404, "api_key_not_found");
    }
  }
}

function toDto(row: {
  publicId: string;
  name: string;
  keyPrefix: string;
  status: string;
  expiresAt: Date | null;
  createdAt: Date;
}): ApiKeyDto {
  return {
    id: row.publicId,
    name: row.name,
    keyPrefix: row.keyPrefix,
    status: row.status,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}
