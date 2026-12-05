import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { TenancyService } from "./application/tenancy-service.js";
import type { SpaceAccessPort } from "./application/space-access.js";
import type { SpaceType } from "./domain/tenancy.js";
import { PostgresTenancyRepository } from "./infrastructure/postgres-tenancy.repository.js";

/**
 * Space writer for aggregates that own their space (graphs). Methods take the
 * caller's db handle so they can join that caller's transaction.
 */
export interface SpaceWriter {
  create(input: {
    orgId: Id;
    workspacePublicId: string;
    name: string;
    type: SpaceType;
    description?: string;
    /** Binds this user as space manager so the creator keeps access. */
    createdBy?: Id;
  }): Promise<{ id: Id; publicId: string }>;
  archive(input: { orgId: Id; spaceId: Id }): Promise<void>;
}

export function createSpaceWriter(db: Db, access?: SpaceAccessPort): SpaceWriter {
  const service = new TenancyService(new PostgresTenancyRepository(db), access);
  return {
    async create(input) {
      const space = await service.createSpace(
        input.orgId,
        {
          workspacePublicId: input.workspacePublicId,
          name: input.name,
          type: input.type,
          ...(input.description === undefined ? {} : { description: input.description }),
        },
        input.createdBy,
      );
      return { id: space.id, publicId: space.publicId };
    },
    archive: (input) => service.archiveSpaceById(input.orgId, input.spaceId),
  };
}
