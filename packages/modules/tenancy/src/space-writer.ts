import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { TenancyService } from "./application/tenancy-service.js";
import type { SpaceAccessPort } from "./application/space-access.js";
import { PostgresTenancyRepository } from "./infrastructure/postgres-tenancy.repository.js";

/** Writes namespaces for aggregates that create or archive their own container. */
export interface NamespaceWriter {
  create(input: {
    orgId: Id;
    name: string;
    description?: string;
    /** Binds this user as namespace manager so the creator keeps access. */
    createdBy?: Id;
  }): Promise<{ id: Id; publicId: string }>;
  archive(input: { orgId: Id; namespaceId: Id }): Promise<void>;
}

/**
 * Compatibility writer for aggregates that still own their legacy space row.
 * Takes the caller's db handle so it can join that caller's transaction.
 */
export interface SpaceWriter {
  create(input: {
    orgId: Id;
    workspacePublicId?: string;
    name: string;
    type?: "graph";
    description?: string;
    /** Binds this user as namespace manager so the creator keeps access. */
    createdBy?: Id;
  }): Promise<{ id: Id; publicId: string }>;
  archive(input: { orgId: Id; spaceId: Id }): Promise<void>;
}

export function createNamespaceWriter(db: Db, access?: SpaceAccessPort): NamespaceWriter {
  const service = new TenancyService(new PostgresTenancyRepository(db), access);
  return {
    async create(input) {
      const namespace = await service.createNamespaceFor(
        input.orgId,
        {
          name: input.name,
          ...(input.description === undefined ? {} : { description: input.description }),
        },
        input.createdBy,
      );
      return { id: namespace.id, publicId: namespace.publicId };
    },
    archive: (input) => service.archiveNamespaceById(input.orgId, input.namespaceId),
  };
}

export function createSpaceWriter(db: Db, access?: SpaceAccessPort): SpaceWriter {
  const writer = createNamespaceWriter(db, access);
  return {
    create: (input) =>
      writer.create({
        orgId: input.orgId,
        name: input.name,
        ...(input.description === undefined ? {} : { description: input.description }),
        ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
      }),
    archive: (input) => writer.archive({ orgId: input.orgId, namespaceId: input.spaceId }),
  };
}
