import type { Db } from "../db/client.js";
import type { ModuleDefinition } from "../lifecycle/application.js";
import { PostgresJobQueue } from "./postgres-job-queue.js";
import {
  registerTaskRoutes,
  type TaskAuthenticator,
  type TaskPrincipal,
} from "./task-routes.js";

export type NamespaceTaskAuthorizer = (
  principal: TaskPrincipal,
  namespacePublicId: string,
) => Promise<number>;

export interface JobsModuleDeps {
  authenticator: TaskAuthenticator | ((db: Db) => TaskAuthenticator);
  authorizeNamespace: NamespaceTaskAuthorizer | ((db: Db) => NamespaceTaskAuthorizer);
  queue?: (db: Db) => Pick<import("./types.js").JobQueue, "list">;
}

function resolve<T>(value: T | ((db: Db) => T), db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}

/** Exposes the read-only task list; workers still own every job transition. */
export function createJobsModule(deps: JobsModuleDeps): ModuleDefinition {
  return {
    name: "jobs",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("jobs module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      registerTaskRoutes(app, {
        authenticator: resolve<TaskAuthenticator>(deps.authenticator, db),
        authorizeNamespace: resolve<NamespaceTaskAuthorizer>(deps.authorizeNamespace, db),
        queue: deps.queue === undefined ? new PostgresJobQueue(db) : deps.queue(db),
      });
    },
  };
}
