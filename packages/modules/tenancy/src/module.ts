import type { ModuleDefinition } from "@corekg/framework";
import type { Db } from "@corekg/framework";
import { ApiKeyService } from "./application/api-key-service.js";
import { AuthService } from "./application/auth-service.js";
import { BootstrapService } from "./application/bootstrap-service.js";
import { CliAuthService } from "./application/cli-auth-service.js";
import { DepartmentService } from "./application/department-service.js";
import { LoginSettingService } from "./application/login-setting-service.js";
import { MemberService } from "./application/member-service.js";
import { OAuthService } from "./application/oauth-service.js";
import { OboService } from "./application/obo-service.js";
import { TenancyService } from "./application/tenancy-service.js";
import { scryptPasswordHasher } from "./infrastructure/password-hasher.js";
import { PostgresAuthRepository } from "./infrastructure/postgres-auth.repository.js";
import { PostgresIdentityRepository } from "./infrastructure/postgres-identity.repository.js";
import { PostgresLoginSettingRepository } from "./infrastructure/postgres-login-setting.repository.js";
import { PostgresOrganizationRepository } from "./infrastructure/postgres-organization.repository.js";
import { PostgresTenancyRepository } from "./infrastructure/postgres-tenancy.repository.js";
import { PostgresTransactionManager } from "./infrastructure/postgres-transaction.js";
import { createAuthProviders } from "./infrastructure/providers.js";
import { authTokens } from "./infrastructure/tokens.js";
import { seedFromEnv } from "./infrastructure/seed.js";
import { createAuthenticator } from "./interfaces/authentication.js";
import { registerApiKeyRoutes } from "./interfaces/api-key.routes.js";
import { registerAuthRoutes } from "./interfaces/auth.routes.js";
import { registerBootstrapRoutes } from "./interfaces/bootstrap.routes.js";
import { registerDepartmentRoutes } from "./interfaces/department.routes.js";
import { registerLoginSettingRoutes } from "./interfaces/login-setting.routes.js";
import { registerMemberRoutes } from "./interfaces/member.routes.js";
import { registerTenancyRoutes } from "./interfaces/tenancy.routes.js";

function buildServices(db: Db, serviceIdentitySecret?: string) {
  const identity = new PostgresIdentityRepository(db);
  const organizations = new PostgresOrganizationRepository(db);
  const auth = new PostgresAuthRepository(db);
  const loginSettings = new PostgresLoginSettingRepository(db);
  const transactions = new PostgresTransactionManager(db);
  const tenancy = new PostgresTenancyRepository(db);

  const providers = createAuthProviders();

  const accounts = new AuthService({
    identity,
    organizations,
    auth,
    loginSettings,
    passwords: scryptPasswordHasher,
    tokens: authTokens,
    transactions,
    sms: providers.sms,
    email: providers.email,
  });
  const oauth = new OAuthService({
    identity,
    authRepository: auth,
    loginSettings,
    tokens: authTokens,
    providers: providers.oauth,
    accounts,
  });
  const cli = new CliAuthService({ authRepository: auth, tokens: authTokens });
  const obo = new OboService({ identity, loginSettings, tokens: authTokens });
  const apiKeys = new ApiKeyService({ auth, tokens: authTokens });
  const bootstrap = new BootstrapService({
    organizations,
    loginSettings,
    passwords: scryptPasswordHasher,
    transactions,
  });
  const members = new MemberService({
    identity,
    organizations,
    passwords: scryptPasswordHasher,
    transactions,
  });
  const departments = new DepartmentService({ organizations, transactions });
  const settings = new LoginSettingService({ loginSettings });
  const authenticator = createAuthenticator(accounts);

  return {
    tenancy,
    accounts,
    oauth,
    cli,
    obo,
    apiKeys,
    bootstrap,
    members,
    departments,
    settings,
    authenticator,
    serviceIdentitySecret,
  };
}

export const TenancyModule: ModuleDefinition = {
  name: "tenancy",
  register(app, context) {
    if (context.db === undefined) {
      context.logger.warn("tenancy module skipped: DATABASE_URL is not set");
      return;
    }
    const services = buildServices(context.db, context.config.serviceIdentitySecret);
    registerTenancyRoutes(app, new TenancyService(services.tenancy));
    registerAuthRoutes(app, {
      accounts: services.accounts,
      oauth: services.oauth,
      cli: services.cli,
      obo: services.obo,
      authenticator: services.authenticator,
      ...(services.serviceIdentitySecret === undefined
        ? {}
        : { serviceIdentitySecret: services.serviceIdentitySecret }),
    });
    registerBootstrapRoutes(app, { bootstrap: services.bootstrap });
    registerMemberRoutes(app, {
      members: services.members,
      authenticator: services.authenticator,
    });
    registerDepartmentRoutes(app, {
      departments: services.departments,
      authenticator: services.authenticator,
    });
    registerLoginSettingRoutes(app, {
      settings: services.settings,
      authenticator: services.authenticator,
    });
    registerApiKeyRoutes(app, {
      apiKeys: services.apiKeys,
      authenticator: services.authenticator,
    });
  },
  async onInit(context) {
    if (context.db === undefined) {
      return;
    }
    const services = buildServices(context.db);
    await seedFromEnv(context.config, services.bootstrap, context.logger);
  },
};
