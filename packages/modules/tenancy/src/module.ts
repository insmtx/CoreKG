import { AppError, type Db, type ModuleDefinition } from "@corekg/framework";
import { ApiKeyService } from "./application/api-key-service.js";
import { AuthService } from "./application/auth-service.js";
import { BootstrapService } from "./application/bootstrap-service.js";
import { CliAuthService } from "./application/cli-auth-service.js";
import { DepartmentService } from "./application/department-service.js";
import type {
  EmailSender,
  OAuthProvider,
  SmsSender,
} from "./application/external-ports.js";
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
import { authTokens } from "./infrastructure/tokens.js";
import { seedFromEnv } from "./infrastructure/seed.js";
import { createAuthenticator, type Authenticator } from "./interfaces/authentication.js";
import { registerApiKeyRoutes } from "./interfaces/api-key.routes.js";
import { registerAuthRoutes } from "./interfaces/auth.routes.js";
import { registerBootstrapRoutes } from "./interfaces/bootstrap.routes.js";
import { registerDepartmentRoutes } from "./interfaces/department.routes.js";
import { registerLoginSettingRoutes } from "./interfaces/login-setting.routes.js";
import { registerMemberRoutes } from "./interfaces/member.routes.js";
import { registerTenancyRoutes } from "./interfaces/tenancy.routes.js";
import type { SpaceAccessPort } from "./application/space-access.js";

export interface TenancyModuleDeps {
  sms?: SmsSender;
  email?: EmailSender;
  oauth?: Partial<Record<string, OAuthProvider>>;
  /** Injected by the assembly layer; absent only when permission is disabled. */
  spaceAccess?: (db: Db) => SpaceAccessPort;
  /** Lets the composition root reuse namespace/department services in API facades. */
  onServices?: (services: {
    tenancy: TenancyService;
    departments: DepartmentService;
  }) => void;
}

function unavailable(): never {
  throw new AppError("not_implemented", 501, "provider_not_configured");
}

/**
 * Builds every tenancy service from one db handle. Shared by the module and by
 * `createTenancyAuthenticator` so both services resolve principals identically.
 */
function createServices(db: Db, deps: TenancyModuleDeps, serviceIdentitySecret?: string) {
  const sms: SmsSender = deps.sms ?? { sendVerifyCode: unavailable };
  const email: EmailSender = deps.email ?? { sendVerifyCode: unavailable };
  const oauth = deps.oauth ?? {};
    const identity = new PostgresIdentityRepository(db);
    const organizations = new PostgresOrganizationRepository(db);
    const auth = new PostgresAuthRepository(db);
    const loginSettings = new PostgresLoginSettingRepository(db);
    const transactions = new PostgresTransactionManager(db);
    const tenancy = new PostgresTenancyRepository(db);

    const accounts = new AuthService({
      identity,
      organizations,
      auth,
      loginSettings,
      passwords: scryptPasswordHasher,
      tokens: authTokens,
      transactions,
      sms,
      email,
    });
    const oauthService = new OAuthService({
      identity,
      authRepository: auth,
      loginSettings,
      tokens: authTokens,
      providers: oauth,
      accounts,
    });
    const services = {
      tenancy,
      accounts,
      oauth: oauthService,
      cli: new CliAuthService({ authRepository: auth, tokens: authTokens }),
      obo: new OboService({ identity, loginSettings, tokens: authTokens }),
      apiKeys: new ApiKeyService({ auth, tokens: authTokens }),
      bootstrap: new BootstrapService({
        organizations,
        loginSettings,
        passwords: scryptPasswordHasher,
        transactions,
      }),
      members: new MemberService({
        identity,
        organizations,
        passwords: scryptPasswordHasher,
        transactions,
      }),
      departments: new DepartmentService({ organizations, transactions }),
      settings: new LoginSettingService({ loginSettings }),
      authenticator: createAuthenticator(accounts),
      serviceIdentitySecret,
    };
  return services;
}

/** Bearer authentication only; for services that do not own tenancy routes. */
export function createTenancyAuthenticator(
  db: Db,
  deps: TenancyModuleDeps = {},
): Authenticator {
  return createServices(db, deps).authenticator;
}

/** Providers are assembled by the backend; without them the related routes answer 501. */
export function createTenancyModule(deps: TenancyModuleDeps = {}): ModuleDefinition {
  return {
    name: "tenancy",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("tenancy module skipped: DATABASE_URL is not set");
        return;
      }
      const services = createServices(context.db, deps, context.config.serviceIdentitySecret);
      const tenancyService = new TenancyService(
        services.tenancy,
        deps.spaceAccess?.(context.db),
      );
      deps.onServices?.({ tenancy: tenancyService, departments: services.departments });
      registerTenancyRoutes(app, tenancyService, services.authenticator);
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
      const services = createServices(context.db, deps);
      await seedFromEnv(context.config, services.bootstrap, context.logger);
    },
  };
}

/** Default module without outbound providers; the backend injects real adapters. */
export const TenancyModule = createTenancyModule();
