import {
  AppError,
  createId,
  withTransaction,
  type Db,
  type PluginRegistry,
} from "@corekg/framework";
import { validateProfileStages, type ContentKind, type StageSpec } from "../domain/profile.js";
import type { PipelineRepository } from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("not_found", 404, "profile_not_found");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

export interface ProfileServiceDeps {
  db: Db;
  repository: PipelineRepository;
  registry: PluginRegistry;
}

export interface CreateProfileInput {
  orgId: number;
  spaceId: number;
  actorId: number;
  name: string;
  contentKind: ContentKind;
  stages: StageSpec[];
  corpusGovernance?: unknown;
}

export class ProfileService {
  constructor(private readonly deps: ProfileServiceDeps) {}

  async create(input: CreateProfileInput): Promise<Awaited<ReturnType<PipelineRepository["insertProfile"]>>> {
    if (input.name.trim() === "") {
      throw INVALID("name_required");
    }
    this.validate(input.stages, input.contentKind);
    const existingDefault = await this.deps.repository.findDefaultProfile(
      input.spaceId,
      input.contentKind,
    );
    return withTransaction(this.deps.db, async (trx) => {
      const version = await this.deps.repository.nextProfileVersion(
        trx,
        input.spaceId,
        input.name,
      );
      return this.deps.repository.insertProfile(trx, {
        publicId: createId(),
        orgId: input.orgId,
        spaceId: input.spaceId,
        name: input.name,
        version,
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
    spaceId: number;
    actorId: number;
    publicId: string;
    stages: StageSpec[];
    corpusGovernance?: unknown;
  }) {
    const existing = await this.deps.repository.findProfileByPublicId(
      input.spaceId,
      input.publicId,
    );
    if (existing === undefined || existing.orgId !== input.orgId) {
      throw NOT_FOUND();
    }
    this.validate(input.stages, existing.contentKind);
    return withTransaction(this.deps.db, async (trx) => {
      const version = await this.deps.repository.nextProfileVersion(
        trx,
        input.spaceId,
        existing.name,
      );
      return this.deps.repository.insertProfile(trx, {
        publicId: createId(),
        orgId: input.orgId,
        spaceId: input.spaceId,
        name: existing.name,
        version,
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

  async activate(input: { orgId: number; spaceId: number; publicId: string }) {
    const profile = await this.get(input.spaceId, input.publicId);
    if (profile.orgId !== input.orgId) {
      throw NOT_FOUND();
    }
    await withTransaction(this.deps.db, (trx) =>
      this.deps.repository.setDefault(trx, input.spaceId, profile.contentKind, profile.id),
    );
    return { ...profile, isDefault: true };
  }

  async list(spaceId: number) {
    return this.deps.repository.listProfiles(spaceId);
  }

  async get(spaceId: number, publicId: string) {
    const profile = await this.deps.repository.findProfileByPublicId(spaceId, publicId);
    if (profile === undefined) {
      throw NOT_FOUND();
    }
    return profile;
  }

  async effective(spaceId: number, contentKind: ContentKind) {
    return this.deps.repository.findDefaultProfile(spaceId, contentKind);
  }

  private validate(stages: StageSpec[], contentKind: ContentKind): void {
    try {
      validateProfileStages(stages, contentKind, this.deps.registry);
    } catch (error) {
      throw INVALID(error instanceof Error ? error.message : String(error));
    }
  }
}
