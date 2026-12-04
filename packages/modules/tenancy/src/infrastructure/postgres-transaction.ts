import { withTransaction, type Db } from "@corekg/framework";
import type { TransactionManager, TransactionScope } from "../application/ports/transaction.js";
import { PostgresAuthRepository } from "./postgres-auth.repository.js";
import { PostgresIdentityRepository } from "./postgres-identity.repository.js";
import { PostgresLoginSettingRepository } from "./postgres-login-setting.repository.js";
import { PostgresOrganizationRepository } from "./postgres-organization.repository.js";
import { PostgresTenancyRepository } from "./postgres-tenancy.repository.js";

/** Binds every repository to the same transaction so a use case commits atomically. */
export class PostgresTransactionManager implements TransactionManager {
  constructor(private readonly db: Db) {}

  transaction<T>(fn: (scope: TransactionScope) => Promise<T>): Promise<T> {
    return withTransaction(this.db, async (trx) => {
      const tenancy = new PostgresTenancyRepository(trx);
      return fn({
        identity: new PostgresIdentityRepository(trx),
        organizations: new PostgresOrganizationRepository(trx),
        auth: new PostgresAuthRepository(trx),
        loginSettings: new PostgresLoginSettingRepository(trx),
        workspaces: { createWorkspace: (orgId, name) => tenancy.createWorkspace(orgId, name) },
      });
    });
  }
}
