import {
  AppError,
  createId,
  withTransaction,
  type Db,
  type PluginCatalog,
} from "@corekg/framework";
import {
  validateProfileStages,
  type ContentKind,
  type ProfilePurpose,
  type StageSpec,
} from "../domain/profile.js";
import type { PipelineRepository } from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("not_found", 404, "profile_not_found");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export interface ProfileServiceDeps {
  db: Db;
  repository: PipelineRepository;
  catalog: PluginCatalog;
}

export interface CreateProfileInput {
  orgId: number;
  namespaceId: number;
  actorId: number;
  name: string;
  contentKind: ContentKind;
  purpose?: ProfilePurpose;
  stages: StageSpec[];
  corpusGovernance?: unknown;
}

export class ProfileService {
  constructor(private readonly deps: ProfileServiceDeps) {}

  async create(input: CreateProfileInput): Promise<Awaited<ReturnType<PipelineRepository["insertProfile"]>>> {
    if (input.name.trim() === "") {
      throw INVALID("name_required");
    }
    const purpose = input.purpose ?? "document_ingestion";
    this.validate(purpose, input.stages, input.contentKind);
    const existingDefault = await this.deps.repository.findDefaultProfile(
      input.namespaceId,
      input.contentKind,
    );
    return withTransaction(this.deps.db, async (trx) => {
      const version = await this.deps.repository.nextProfileVersion(
        trx,
        input.namespaceId,
        input.name,
      );
      return this.deps.repository.insertProfile(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name: input.name,
        version,
        purpose,
        contentKind: input.contentKind,
        stages: input.stages,
        ...(input.corpusGovernance === undefined
          ? {}
          : { corpusGovernance: input.corpusGovernance }),
        isDefault: existingDefault === undefined,
        createdBy: input.actorId,
      });
    });
  }

  async createVersion(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    publicId: string;
    purpose?: ProfilePurpose;
    stages: StageSpec[];
    corpusGovernance?: unknown;
  }) {
    const existing = await this.deps.repository.findProfileByPublicId(
      input.namespaceId,
      input.publicId,
    );
    if (existing === undefined || existing.orgId !== input.orgId) {
      throw NOT_FOUND();
    }
    const purpose = input.purpose ?? existing.purpose;
    this.validate(purpose, input.stages, existing.contentKind);
    return withTransaction(this.deps.db, async (trx) => {
      const version = await this.deps.repository.nextProfileVersion(
        trx,
        input.namespaceId,
        existing.name,
      );
      return this.deps.repository.insertProfile(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        name: existing.name,
        version,
        purpose,
        contentKind: existing.contentKind,
        stages: input.stages,
        ...(input.corpusGovernance === undefined && existing.corpusGovernance === undefined
          ? {}
          : {
              corpusGovernance: input.corpusGovernance ?? existing.corpusGovernance,
            }),
        isDefault: false,
        createdBy: input.actorId,
      });
    });
  }

  async activate(input: { orgId: number; namespaceId: number; publicId: string }) {
    const profile = await this.get(input.namespaceId, input.publicId);
    if (profile.orgId !== input.orgId) {
      throw NOT_FOUND();
    }
    this.validate(profile.purpose, profile.stages, profile.contentKind);
    await withTransaction(this.deps.db, (trx) =>
      this.deps.repository.setDefault(trx, input.namespaceId, profile.contentKind, profile.id),
    );
    return { ...profile, isDefault: true };
  }

  async list(namespaceId: number) {
    return this.deps.repository.listProfiles(namespaceId);
  }

  async get(namespaceId: number, publicId: string) {
    const profile = await this.deps.repository.findProfileByPublicId(namespaceId, publicId);
    if (profile === undefined) {
      throw NOT_FOUND();
    }
    return profile;
  }

  async effective(namespaceId: number, contentKind: ContentKind) {
    return this.deps.repository.findDefaultProfile(namespaceId, contentKind);
  }

  private validate(
    purpose: ProfilePurpose,
    stages: StageSpec[],
    contentKind: ContentKind,
  ): void {
    try {
      validateProfileStages({ purpose, contentKind, stages }, this.deps.catalog);
    } catch (error) {
      throw INVALID(error instanceof Error ? error.message : String(error));
    }
  }
}
