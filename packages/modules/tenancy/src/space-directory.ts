import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { TenancyService } from "./application/tenancy-service.js";
import { PostgresTenancyRepository } from "./infrastructure/postgres-tenancy.repository.js";

/**
 * Resolves space public ids for a caller's org. Declared here so consumers can
 * depend on the shape without importing tenancy domain types.
 */
export interface SpaceDirectory {
  /** Returns internal ids in input order; unknown or cross-org ids throw not_found. */
  resolve(orgId: Id, publicIds: string[]): Promise<Id[]>;
  /** Reverse lookup for response DTOs; unknown ids are omitted. */
  publicIds(orgId: Id, ids: Id[]): Promise<Map<Id, string>>;
}

/** Binds the directory to the PostgreSQL tenancy repository. */
export function createSpaceDirectory(db: Db): SpaceDirectory {
  const service = new TenancyService(new PostgresTenancyRepository(db));
  return {
    resolve: (orgId, publicIds) => service.resolveNamespaces(orgId, publicIds),
    publicIds: (orgId, ids) => service.publicIdsOf(orgId, ids),
  };
}
