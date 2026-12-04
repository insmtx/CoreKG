import { AppError, type Logger, type ServerConfig } from "@corekg/framework";
import type { BootstrapService } from "../application/bootstrap-service.js";

/** Idempotent env seed: skips when the database already has an organization. */
export async function seedFromEnv(
  config: ServerConfig,
  service: BootstrapService,
  logger: Logger,
): Promise<void> {
  const bootstrap = config.bootstrap;
  if (bootstrap === undefined) {
    logger.warn(
      "bootstrap seed skipped: BOOTSTRAP_ORG_NAME, BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD are not all set",
    );
    return;
  }

  try {
    await service.initialize({
      orgName: bootstrap.orgName,
      adminEmail: bootstrap.adminEmail,
      adminPassword: bootstrap.adminPassword,
      ...(bootstrap.adminName === undefined ? {} : { adminName: bootstrap.adminName }),
      ...(bootstrap.domainName === undefined ? {} : { domainName: bootstrap.domainName }),
      ...(bootstrap.jwtSecret === undefined ? {} : { jwtSecret: bootstrap.jwtSecret }),
      ...(bootstrap.apiKey === undefined ? {} : { apiKey: bootstrap.apiKey }),
    });
    logger.info({ org: bootstrap.orgName }, "bootstrap seed finished");
  } catch (error) {
    if (error instanceof AppError && error.code === "conflict") {
      logger.info("bootstrap seed skipped: already initialized");
      return;
    }
    throw error;
  }
}
