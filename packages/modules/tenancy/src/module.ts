import type { ModuleDefinition } from "@corekg/framework";
import { BootstrapService } from "./application/bootstrap-service.js";
import { TenancyService } from "./application/tenancy-service.js";
import { scryptPasswordHasher } from "./infrastructure/password-hasher.js";
import { PostgresLoginSettingRepository } from "./infrastructure/postgres-login-setting.repository.js";
import { PostgresOrganizationRepository } from "./infrastructure/postgres-organization.repository.js";
import { PostgresTenancyRepository } from "./infrastructure/postgres-tenancy.repository.js";
import { PostgresTransactionManager } from "./infrastructure/postgres-transaction.js";
import { seedFromEnv } from "./infrastructure/seed.js";
import { registerTenancyRoutes } from "./interfaces/tenancy.routes.js";

export const TenancyModule: ModuleDefinition = {
  name: "tenancy",
  register(app, context) {
    if (context.db === undefined) {
      context.logger.warn("tenancy module skipped: DATABASE_URL is not set");
      return;
    }
    const service = new TenancyService(new PostgresTenancyRepository(context.db));
    registerTenancyRoutes(app, service);
  },
  async onInit(context) {
    if (context.db === undefined) {
      return;
    }
    const organizations = new PostgresOrganizationRepository(context.db);
    const loginSettings = new PostgresLoginSettingRepository(context.db);
    const transactions = new PostgresTransactionManager(context.db);
    const bootstrap = new BootstrapService({
      organizations,
      loginSettings,
      passwords: scryptPasswordHasher,
      transactions,
    });
    await seedFromEnv(context.config, bootstrap, context.logger);
  },
};
