import type { Transaction } from "kysely";
import type { Database, Db, PluginCatalog, StepArtifact } from "@corekg/framework";
import type { ContentKind, ProcessingProfile, ProfilePurpose, StageSpec } from "../domain/profile.js";
import type { PipelineRun, PipelineStep, RunStatus, StepAttempt } from "../domain/run.js";

export type Trx = Transaction<Database>;

/** Minimal read view of the external operation ledger used before retries. */
export interface ExternalOperationDirectory {
  listUnknown(input: {
    orgId: number;
    namespaceId?: number;
    pipelineRunId?: number;
    limit?: number;
  }): Promise<unknown[]>;
}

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

export type RunOrigin = "initial" | "reparse";

export interface CreateRunInput {
  publicId: string;
  orgId: number;
  namespaceId: number;
  documentId: number;
  documentVersionId: number;
  profileId: number;
  profileVersion: number;
  origin: RunOrigin;
  idempotencyKey: string;
  fenceToken: number;
  planSnapshot: unknown;
}

export interface LockedVersionForStart {
  orgId: number;
  namespaceId: number;
  documentId: number;
  generation: number;
  contentKind: ContentKind;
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
  lockVersionForStart(trx: Trx, versionId: number): Promise<LockedVersionForStart | undefined>;
  bumpGeneration(trx: Trx, versionId: number): Promise<number>;
  cancelRunningRuns(trx: Trx, versionId: number, reason: string): Promise<number>;
  createRun(trx: Trx, input: CreateRunInput): Promise<PipelineRun>;
  createSteps(trx: Trx, runId: number, stages: StageSpec[]): Promise<PipelineStep[]>;
  findRunByPublicId(namespaceId: number, publicId: string): Promise<PipelineRun | undefined>;
  findRunDetail(namespaceId: number, publicId: string): Promise<RunListRow | undefined>;
  listRuns(input: ListRunsInput): Promise<{ items: RunListRow[]; total: number }>;
  findRunByIdempotencyKey(versionId: number, key: string): Promise<PipelineRun | undefined>;
  findRunById(runId: number): Promise<PipelineRun | undefined>;
  findSteps(runId: number): Promise<PipelineStep[]>;
  insertArtifacts(
    trx: Trx,
    runId: number,
    stepId: number | null,
    artifacts: StepArtifact[],
  ): Promise<void>;
  /** Pass trx to see artifacts inserted in the same uncommitted transaction. */
  findArtifacts(runId: number, trx?: Trx): Promise<StepArtifact[]>;
  updateStepInput(trx: Trx, stepId: number, input: unknown): Promise<void>;
  markStepRunning(trx: Trx, stepId: number): Promise<void>;
  markStepCompleted(trx: Trx, stepId: number, output: unknown): Promise<boolean>;
  /** When attemptNo is given, only that attempt may fail the step (stale redelivery guard). */
  markStepFailed(trx: Trx, stepId: number, error: string, attemptNo?: number): Promise<boolean>;
  markStepBlocked(trx: Trx, stepId: number, error: string): Promise<boolean>;
  finishRun(
    trx: Trx,
    runId: number,
    status: RunStatus,
    error: string,
  ): Promise<boolean>;
  /** Creates (or lease-refreshes) the running attempt and mirrors the lease onto the step. */
  createAttempt(trx: Trx, input: { stepId: number; attemptNo: number }): Promise<void>;
  completeAttempt(
    trx: Trx,
    input: { stepId: number; attemptNo: number; status: "succeeded" | "failed"; error?: string },
  ): Promise<void>;
  findAttempts(stepId: number): Promise<StepAttempt[]>;
  incrementAttemptCount(trx: Trx, stepId: number): Promise<number>;
  resetStepForRetry(trx: Trx, stepId: number): Promise<boolean>;
  findExpiredAttempts(
    now: Date,
    limit: number,
  ): Promise<Array<{ stepId: number; runId: number; attemptNo: number }>>;
  expireAttempt(trx: Trx, stepId: number, attemptNo: number, error?: string): Promise<boolean>;
  findRunByIdForUpdate(trx: Trx, runId: number): Promise<PipelineRun | undefined>;
  resumeRunForRetry(trx: Trx, runId: number, stepNo: number): Promise<boolean>;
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
  resetForReparse(trx: Trx, versionId: number): Promise<void>;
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
  origin: RunOrigin;
  idempotencyKey?: string;
  orgId: number;
  namespaceId: number;
  documentId: number;
  versionId: number;
  mimeType: string;
  fileName: string;
  contentKind: ContentKind;
  /** Uploading/reparsing actor recorded on the run-initial document_version artifact. */
  actorId?: number;
}

export interface PipelineServiceDeps {
  db: Db;
  repository: PipelineRepository;
  catalog: PluginCatalog;
}
