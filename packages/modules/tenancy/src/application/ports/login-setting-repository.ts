import type { Id } from "@corekg/shared";
import type {
  IntegrationKind,
  IntegrationSetting,
  JwtSetting,
  LoginSetting,
} from "../../domain/login-setting.js";

export type CreateLoginSettingInput = Omit<LoginSetting, "id" | "publicId" | "status">;
export type UpdateLoginSettingInput = Partial<Omit<LoginSetting, "id" | "publicId">>;

export interface LoginSettingRepository {
  /** Longest matching path prefix wins; `path` undefined means the domain default. */
  findLoginSetting(domainName: string, path: string | undefined): Promise<LoginSetting | undefined>;
  listLoginSettings(): Promise<LoginSetting[]>;
  createLoginSetting(input: CreateLoginSettingInput): Promise<LoginSetting>;
  updateLoginSetting(id: Id, input: UpdateLoginSettingInput): Promise<LoginSetting>;
  deleteLoginSetting(id: Id): Promise<void>;
  findJwtSetting(issuer: string): Promise<JwtSetting | undefined>;
  listJwtSettings(): Promise<JwtSetting[]>;
  upsertJwtSetting(input: JwtSetting): Promise<JwtSetting>;
  findIntegrationSetting(kind: IntegrationKind): Promise<IntegrationSetting | undefined>;
  listIntegrationSettings(): Promise<IntegrationSetting[]>;
  upsertIntegrationSetting(kind: IntegrationKind, config: unknown): Promise<IntegrationSetting>;
}
