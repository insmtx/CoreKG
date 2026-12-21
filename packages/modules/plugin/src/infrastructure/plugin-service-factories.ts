import type { Db } from "@corekg/framework";
import { PluginServiceDirectory } from "../application/plugin-service-directory.js";
import { PluginServiceInvoker } from "../application/plugin-service-invoker.js";
import { PostgresPluginServiceRepository } from "./postgres-plugin-service.repository.js";

/** Directory of active plugin services for later phases (Plan 4 federated query). */
export function createPluginServiceDirectory(db: Db): PluginServiceDirectory {
  return new PluginServiceDirectory({ repository: new PostgresPluginServiceRepository(db) });
}

/** Invoker wired to the Postgres service repository; `fetch`/`now` stay injectable. */
export function createPluginServiceInvoker(options: {
  db: Db;
  callbackSecret: string;
  fetch?: typeof fetch;
  now?: () => Date;
}): PluginServiceInvoker {
  return new PluginServiceInvoker({
    db: options.db,
    repository: new PostgresPluginServiceRepository(options.db),
    callbackSecret: options.callbackSecret,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
}
