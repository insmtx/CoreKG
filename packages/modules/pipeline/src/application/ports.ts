import type { Transaction } from "kysely";
import type { Database, Db, PluginCatalog } from "@corekg/framework";
import type { ContentKind, ProcessingProfile, ProfilePurpose, StageSpec } from "../domain/profile.js";
import type { PipelineRun, PipelineStep, RunStatus } from "../domain/run.js";

export type Trx = Transaction<Database>;

export interface InsertProfileInput {
  publicId: string;
  orgId: number;
  namespaceId: number;
  name: string;
  version: number;
  purpose: ProfilePurpose;
  contentKind: ContentKind;
  stages: StageSpec[];
  corpusGovernance?: unknown;
  isDefault: boolean;
  createdBy: number;
}

export interface CreateRunInput {
  publicId: string;
  orgId: number;
  namespaceId: number;
  documentId: number;
  documentVersionId: number;
  profileId: number;
  profileVersion: number;
}

export interface RunListRow {
  run: PipelineRun;
  profilePublicId: string;
  profileName: string;
  documentPublicId: string;
  documentTitle: string;
}

export interface ListRunsInput {
  namespaceId: number;
  status?: RunStatus;
  profilePublicId?: string;
  documentPublicId?: string;
  limit: number;
  offset: number;
}

export interface PipelineRepository {
  insertProfile(trx: Trx, input: InsertProfileInput): Promise<ProcessingProfile>;
  findProfileByPublicId(namespaceId: number, publicId: string): Promise<ProcessingProfile | undefined>;
  findDefaultProfile(
    namespaceId: number,
    contentKind: ContentKind,
  ): Promise<ProcessingProfile | undefined>;
  listProfiles(namespaceId: number): Promise<ProcessingProfile[]>;
  nextProfileVersion(trx: Trx, namespaceId: number, name: string): Promise<number>;
  setDefault(
    trx: Trx,
    namespaceId: number,
    contentKind: ContentKind,
    profileId: number,
  ): Promise<void>;
  createRun(trx: Trx, input: CreateRunInput): Promise<PipelineRun>;
  createSteps(trx: Trx, runId: number, stages: StageSpec[]): Promise<PipelineStep[]>;
  findRunByPublicId(namespaceId: number, publicId: string): Promise<PipelineRun | undefined>;
  findRunDetail(namespaceId: number, publicId: string): Promise<RunListRow | undefined>;
  listRuns(input: ListRunsInput): Promise<{ items: RunListRow[]; total: number }>;
  findRunByVersion(versionId: number, profileVersion: number): Promise<PipelineRun | undefined>;
  findRunById(runId: number): Promise<PipelineRun | undefined>;
  findSteps(runId: number): Promise<PipelineStep[]>;
  markStepRunning(trx: Trx, stepId: number): Promise<void>;
  markStepCompleted(trx: Trx, stepId: number, output: unknown): Promise<boolean>;
  markStepFailed(trx: Trx, stepId: number, error: string): Promise<boolean>;
  markStepBlocked(trx: Trx, stepId: number, error: string): Promise<boolean>;
  finishRun(
    trx: Trx,
    runId: number,
    status: RunStatus,
    error: string,
  ): Promise<boolean>;
}

export interface VersionContext {
  versionId: number;
  documentId: number;
  orgId: number;
  namespaceId: number;
  mimeType: string;
  fileName: string;
  contentKind: ContentKind;
}

export interface DocumentVersionPort {
  setProfileVersion(trx: Trx, versionId: number, profileVersion: number): Promise<void>;
  findVersionContext(versionId: number): Promise<VersionContext | undefined>;
}

export interface StageConfigResolver {
  resolve(input: {
    profile: ProcessingProfile;
    stage: StageSpec;
    catalog: PluginCatalog;
  }): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export const identityStageConfigResolver: StageConfigResolver = {
  resolve: ({ stage }) => stage.config,
};

export interface PipelineStartInput {
  orgId: number;
  namespaceId: number;
  documentId: number;
  versionId: number;
  mimeType: string;
  fileName: string;
  contentKind: ContentKind;
}

export interface PipelineServiceDeps {
  db: Db;
  repository: PipelineRepository;
  catalog: PluginCatalog;
}
