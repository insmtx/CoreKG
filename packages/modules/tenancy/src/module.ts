import type { ModuleDefinition } from "@corekg/framework";
import { TenancyService } from "./application/tenancy-service.js";
import { PostgresTenancyRepository } from "./infrastructure/postgres-tenancy.repository.js";
import { seedTenancy } from "./infrastructure/seed.js";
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
    await seedTenancy(context.db, context.config, context.logger);
  },
};
