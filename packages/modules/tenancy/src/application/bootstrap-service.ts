import { randomBytes } from "node:crypto";
import { AppError } from "@corekg/framework";
import type { PasswordHasher } from "./ports/credentials.js";
import type { LoginSettingRepository } from "./ports/login-setting-repository.js";
import type { OrganizationRepository } from "./ports/organization-repository.js";
import type { TransactionManager } from "./ports/transaction.js";

const ISSUER = "corekg";
const DEFAULT_DOMAIN = "localhost";
const JWT_TTL_SECONDS = 480 * 60 * 60;

export interface BootstrapInput {
  orgName: string;
  adminEmail: string;
  adminPassword: string;
  adminName?: string;
  domainName?: string;
  jwtSecret?: string;
  apiKey?: string;
}

export interface BootstrapDeps {
  organizations: OrganizationRepository;
  loginSettings: LoginSettingRepository;
  passwords: PasswordHasher;
  transactions: TransactionManager;
}

export class BootstrapService {
  constructor(private readonly deps: BootstrapDeps) {}

  async status(): Promise<{ initialized: boolean; loginUrl: string | null }> {
    if (!(await this.deps.organizations.hasOrganizations())) {
      return { initialized: false, loginUrl: null };
    }
    const settings = await this.deps.loginSettings.listLoginSettings();
    const loginUrl = settings.find((setting) => setting.loginUrl !== null)?.loginUrl ?? null;
    return { initialized: true, loginUrl };
  }

  async initialize(input: BootstrapInput): Promise<void> {
    const orgName = input.orgName.trim();
    const email = input.adminEmail.trim().toLowerCase();
    if (orgName.length === 0) {
      throw new AppError("invalid_argument", 400, "org_name_required");
    }
    if (!email.includes("@")) {
      throw new AppError("invalid_argument", 400, "invalid_email");
    }
    if (input.adminPassword.length < 8 || input.adminPassword.length > 128) {
      throw new AppError("invalid_argument", 400, "invalid_password");
    }
    const passwordHash = await this.deps.passwords.hash(input.adminPassword);
    const domainName = (input.domainName ?? DEFAULT_DOMAIN).toLowerCase();
    const name = input.adminName?.trim() || email;

    await this.deps.transactions.transaction(async (tx) => {
      await tx.organizations.lockBootstrap();
      if (await tx.organizations.hasOrganizations()) {
        throw new AppError("conflict", 409, "already_initialized");
      }

      const user = await tx.identity.createUser({
        email,
        displayName: name,
        passwordHash,
      });
      const org = await tx.organizations.createOrganization(orgName);
      await tx.workspaces.createWorkspace(org.id, "default");
      const company = await tx.identity.createUin({
        userId: user.id,
        orgId: org.id,
        subjectType: "company",
        issuer: ISSUER,
        name,
      });
      await tx.identity.createUin({
        userId: user.id,
        orgId: null,
        subjectType: "individual",
        issuer: ISSUER,
        name,
      });
      const employee = await tx.organizations.createEmployee({
        orgId: org.id,
        userId: user.id,
        uinId: company.id,
        sysRole: "sys_admin",
      });
      // V2 seeds a root department named after the org and puts the admin in it;
      // the org roster and department tree rely on that root existing.
      const rootDepartment = await tx.organizations.createDepartment({
        orgId: org.id,
        parentId: null,
        name: org.name,
        sort: 1000,
      });
      await tx.organizations.setEmployeeDepartments(employee.id, [rootDepartment.id]);

      if ((await tx.loginSettings.findLoginSetting(domainName, undefined)) === undefined) {
        await tx.loginSettings.createLoginSetting({
          domainName,
          path: null,
          env: null,
          isEnableWechat: false,
          isEnableWechatcom: false,
          isEnablePhone: false,
          isEnableEmail: true,
          isEnablePassword: true,
          title: null,
          imageUrl: null,
          appId: null,
          appIdCom: null,
          agentId: null,
          allowRegister: true,
          issuer: ISSUER,
          authKey: null,
          loginUrl: null,
          githubClientId: null,
          config: {},
        });
      }
      if ((await tx.loginSettings.findJwtSetting(ISSUER)) === undefined) {
        await tx.loginSettings.upsertJwtSetting({
          id: 0,
          issuer: ISSUER,
          secret: input.jwtSecret ?? randomBytes(32).toString("hex"),
          expireSeconds: JWT_TTL_SECONDS,
          audience: "user",
          status: "active",
        });
      }
      if (input.apiKey !== undefined && input.apiKey.length > 0) {
        await tx.auth.createApiKey({
          orgId: org.id,
          userId: user.id,
          uinId: company.id,
          name: "bootstrap",
          plaintext: input.apiKey,
        });
      }
    });
  }
}
