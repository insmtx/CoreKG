import type { Transaction } from "kysely";
import type { Database } from "@corekg/framework";
import type { ContentKind, ProcessingProfile, StageSpec } from "../domain/profile.js";
import type { PipelineRun, PipelineStep, RunStatus } from "../domain/run.js";

export type Trx = Transaction<Database>;

export interface InsertProfileInput {
  orgId: number;
  spaceId: number;
  name: string;
  version: number;
  contentKind: ContentKind;
  stages: StageSpec[];
  isDefault: boolean;
  createdBy?: number;
}

export interface CreateRunInput {
  orgId: number;
  spaceId: number;
  documentId: number;
  documentVersionId: number;
  profileId: number;
  profileVersion: number;
}

export interface PipelineRepository {
  insertProfile(trx: Trx, input: InsertProfileInput): Promise<ProcessingProfile>;
  findProfileByPublicId(spaceId: number, publicId: string): Promise<ProcessingProfile | undefined>;
  findDefaultProfile(
    spaceId: number,
    contentKind: ContentKind,
  ): Promise<ProcessingProfile | undefined>;
  listProfiles(spaceId: number): Promise<ProcessingProfile[]>;
  nextProfileVersion(trx: Trx, spaceId: number, name: string): Promise<number>;
  setDefault(
    trx: Trx,
    spaceId: number,
    contentKind: ContentKind,
    profileId: number,
  ): Promise<void>;
  createRun(trx: Trx, input: CreateRunInput): Promise<PipelineRun>;
  createSteps(trx: Trx, runId: number, stages: StageSpec[]): Promise<PipelineStep[]>;
  findRunByPublicId(spaceId: number, publicId: string): Promise<PipelineRun | undefined>;
  findRunById(id: number): Promise<PipelineRun | undefined>;
  findRunByVersion(versionId: number, profileVersion: number): Promise<PipelineRun | undefined>;
  findSteps(runId: number): Promise<PipelineStep[]>;
  markStepRunning(trx: Trx, stepId: number): Promise<void>;
  markStepCompleted(trx: Trx, stepId: number, output: unknown): Promise<void>;
  markStepFailed(trx: Trx, stepId: number, error: string): Promise<void>;
  markStepBlocked(trx: Trx, stepId: number, error: string): Promise<void>;
  finishRun(trx: Trx, runId: number, status: RunStatus, error: string): Promise<void>;
}
