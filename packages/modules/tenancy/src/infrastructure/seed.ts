import { withTransaction, type Db, type Logger, type ServerConfig } from "@corekg/framework";
import { PostgresTenancyRepository } from "./postgres-tenancy.repository.js";

/**
 * Idempotent bootstrap: only the first service instance on an empty database
 * creates the org, its default workspace, the admin user and the API key.
 */
export async function seedTenancy(
  db: Db,
  config: ServerConfig,
  logger: Logger,
): Promise<void> {
  const bootstrap = config.bootstrap;
  if (bootstrap === undefined) {
    logger.info("bootstrap seed skipped: BOOTSTRAP_* not set");
    return;
  }

  const created = await withTransaction(db, async (trx) => {
    const repo = new PostgresTenancyRepository(trx);
    if (await repo.hasOrganizations()) {
      return false;
    }
    const org = await repo.createOrganization(bootstrap.orgName);
    await repo.createWorkspace(org.id, "default");
    const user = await repo.createUser(org.id, bootstrap.adminEmail);
    await repo.createApiKey({
      orgId: org.id,
      userId: user.id,
      name: "bootstrap",
      plaintext: bootstrap.apiKey,
    });
    return true;
  });

  logger.info({ created }, "bootstrap seed finished");
}
