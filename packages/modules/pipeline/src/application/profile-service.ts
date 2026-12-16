import {
  AppError,
  allowAllPluginGate,
  createId,
  withTransaction,
  type Db,
  type NamespacePluginGate,
  type PluginCatalog,
} from "@corekg/framework";
import { validateProfileStages, type ContentKind, type StageSpec } from "../domain/profile.js";
import type { PipelineRepository } from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("not_found", 404, "profile_not_found");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

const pluginKeyOf = (plugin: string): string => plugin.split("@")[0] ?? plugin;

export interface ProfileServiceDeps {
  db: Db;
  repository: PipelineRepository;
  catalog: PluginCatalog;
  gate?: NamespacePluginGate;
}

export interface CreateProfileInput {
  orgId: number;
  namespaceId: number;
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
    await this.assertPluginsEnabled(input.namespaceId, input.stages);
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
    this.validate(input.stages, existing.contentKind);
    await this.assertPluginsEnabled(input.namespaceId, input.stages);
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

  private validate(stages: StageSpec[], contentKind: ContentKind): void {
    try {
      validateProfileStages(stages, contentKind, this.deps.catalog);
    } catch (error) {
      throw INVALID(error instanceof Error ? error.message : String(error));
    }
  }

  private async assertPluginsEnabled(namespaceId: number, stages: StageSpec[]): Promise<void> {
    const gate = this.deps.gate ?? allowAllPluginGate;
    const keys = ["processing.workflow", ...stages.map((stage) => pluginKeyOf(stage.plugin))];
    for (const key of keys) {
      if (!(await gate.isEnabled(namespaceId, key))) {
        throw INVALID(`profile_invalid: plugin_disabled:${key}`);
      }
    }
  }
}
