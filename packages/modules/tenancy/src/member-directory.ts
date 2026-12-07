import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { PostgresTenancyRepository } from "./infrastructure/postgres-tenancy.repository.js";

/** Translates member public ids to the internal user ids used by ACL rows. */
export interface MemberDirectory {
  userIdsByPublicIds(orgId: Id, publicIds: string[]): Promise<Map<string, Id>>;
  publicIdsByUserIds(orgId: Id, userIds: Id[]): Promise<Map<Id, string>>;
}

export function createMemberDirectory(db: Db): MemberDirectory {
  const repository = new PostgresTenancyRepository(db);
  return {
    userIdsByPublicIds: (orgId, publicIds) =>
      repository.findUserIdsByEmployeePublicIds(orgId, publicIds),
    publicIdsByUserIds: (orgId, userIds) =>
      repository.findEmployeePublicIdsByUserIds(orgId, userIds),
  };
}
