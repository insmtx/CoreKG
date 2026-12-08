import { AppError, withTransaction, type Db } from "@corekg/framework";
import {
  validateProfileStages,
  type ContentKind,
  type ProcessingProfile,
  type StageCatalog,
  type StageSpec,
} from "../domain/profile.js";
import type { PipelineRepository } from "./ports.js";

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (message: string): AppError => new AppError("not_found", 404, message);
const conflict = (message: string): AppError => new AppError("conflict", 409, message);

/** The partial unique indexes are the source of truth for default/version races. */
function translate(error: unknown): never {
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "23505"
  ) {
    throw conflict("profile_conflict");
  }
  throw error;
}

export interface ProfileServiceDeps {
  db: Db;
  repository: PipelineRepository;
  registry: StageCatalog;
}

export interface CreateProfileInput {
  orgId: number;
  spaceId: number;
  actorId: number;
  name: string;
  contentKind: ContentKind;
  stages: StageSpec[];
}

export interface CreateProfileVersionInput {
  spaceId: number;
  actorId: number;
  publicId: string;
  stages: StageSpec[];
}

function nameOf(raw: string): string {
  const name = String(raw ?? "").trim();
  if (name === "") throw invalid("profile_name_required");
  return name;
}

function contentKindOf(raw: string): ContentKind {
  if (raw !== "text" && raw !== "excel") throw invalid("profile_content_kind_invalid");
  return raw;
}

export class ProfileService {
  private readonly db: Db;
  private readonly repository: PipelineRepository;
  private readonly registry: StageCatalog;

  constructor(deps: ProfileServiceDeps) {
    this.db = deps.db;
    this.repository = deps.repository;
    this.registry = deps.registry;
  }

  async create(input: CreateProfileInput): Promise<ProcessingProfile> {
    const name = nameOf(input.name);
    const contentKind = contentKindOf(input.contentKind);
    const stages = this.stagesOf(input.stages, contentKind);
    const isDefault = (await this.repository.findDefaultProfile(input.spaceId, contentKind)) === undefined;
    try {
      return await withTransaction(this.db, async (trx) => {
        const version = await this.repository.nextProfileVersion(trx, input.spaceId, name);
        return this.repository.insertProfile(trx, {
          orgId: input.orgId,
          spaceId: input.spaceId,
          name,
          version,
          contentKind,
          stages,
          isDefault,
          createdBy: input.actorId,
        });
      });
    } catch (error) {
      return translate(error);
    }
  }

  async createVersion(input: CreateProfileVersionInput): Promise<ProcessingProfile> {
    const base = await this.get(input.spaceId, input.publicId);
    const stages = this.stagesOf(input.stages, base.contentKind);
    try {
      return await withTransaction(this.db, async (trx) => {
        const version = await this.repository.nextProfileVersion(trx, base.spaceId, base.name);
        return this.repository.insertProfile(trx, {
          orgId: base.orgId,
          spaceId: base.spaceId,
          name: base.name,
          version,
          contentKind: base.contentKind,
          stages,
          isDefault: false,
          createdBy: input.actorId,
        });
      });
    } catch (error) {
      return translate(error);
    }
  }

  async activate(spaceId: number, publicId: string): Promise<void> {
    const profile = await this.get(spaceId, publicId);
    await withTransaction(this.db, (trx) =>
      this.repository.setDefault(trx, spaceId, profile.contentKind, profile.id),
    );
  }

  list(spaceId: number): Promise<ProcessingProfile[]> {
    return this.repository.listProfiles(spaceId);
  }

  async get(spaceId: number, publicId: string): Promise<ProcessingProfile> {
    const profile = await this.repository.findProfileByPublicId(spaceId, publicId);
    if (profile === undefined) {
      throw notFound("profile_not_found");
    }
    return profile;
  }

  effective(spaceId: number, contentKind: ContentKind): Promise<ProcessingProfile | undefined> {
    return this.repository.findDefaultProfile(spaceId, contentKindOf(contentKind));
  }

  private stagesOf(raw: StageSpec[], contentKind: ContentKind): StageSpec[] {
    if (!Array.isArray(raw) || raw.length === 0) throw invalid("profile_stages_required");
    try {
      validateProfileStages(raw, contentKind, this.registry);
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : "profile_invalid");
    }
    return raw;
  }
}
