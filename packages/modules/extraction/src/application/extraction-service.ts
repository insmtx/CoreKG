import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Candidate, ExtractionRun } from "../domain/extraction.js";
import type { ExtractionEnqueuer } from "./extraction-enqueuer.js";
import { PIPELINE_VERSION, PROMPT_VERSION } from "./extraction-enqueuer.js";
import {
  buildRunSnapshot,
  DEFAULT_MAX_INPUT_CHARS,
  MAX_INPUT_CHARS_LIMIT,
  planExtractionRun,
} from "./extraction-run-service.js";
import type {
  ExtractionGraph,
  ExtractionModelProfile,
  ExtractionModelProvider,
  ExtractionRepository,
  GraphDirectory,
  ModelProfileDirectory,
  OntologyReader,
  VersionTarget,
} from "./ports.js";

export interface ExtractionServiceOptions {
  ontology: OntologyReader;
  /** Absent directory degrades to "unresolved" model fields plus a warning. */
  modelProfiles?: ModelProfileDirectory;
  warn?: (message: string) => void;
}

export interface ExtractionTriggerInput {
  documentIds: string[] | undefined;
  documentVersionIds: string[] | undefined;
  modelProfileId?: string;
  promptVersion?: string;
  maxInputChars?: number;
  createdBy: Id;
}

interface ResolvedProfile {
  profile: ExtractionModelProfile | null;
  provider: ExtractionModelProvider | null;
  requestedPublicId: string | null;
}

export class ExtractionService {
  constructor(
    private readonly repository: ExtractionRepository,
    private readonly directory: GraphDirectory,
    private readonly enqueuer: ExtractionEnqueuer,
    private readonly options: ExtractionServiceOptions,
  ) {}

  /** Queues one run per selected parsed version; replays return the existing run. */
  async trigger(
    orgId: Id,
    graphPublicId: string,
    input: ExtractionTriggerInput,
  ): Promise<ExtractionRun[]> {
    const graph = await this.directory.find(orgId, graphPublicId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    const namespaceId = graphNamespaceId(graph);
    const promptVersion = input.promptVersion ?? PROMPT_VERSION;
    if (promptVersion !== PROMPT_VERSION) {
      throw new AppError("invalid_argument", 400, "unsupported prompt_version");
    }
    const maxInputChars = input.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
    if (!Number.isInteger(maxInputChars) || maxInputChars < 1 || maxInputChars > MAX_INPUT_CHARS_LIMIT) {
      throw new AppError("invalid_argument", 400, "max_input_chars must be 1..2000000");
    }
    const resolved = await this.resolveProfile(orgId, input.modelProfileId);
    const targets = await this.repository.resolveVersionTargets({
      orgId,
      namespaceId,
      graphId: graph.id,
      documentPublicIds: input.documentIds,
      versionPublicIds: input.documentVersionIds,
    });
    const runs: ExtractionRun[] = [];
    for (const target of targets) {
      runs.push(
        await this.createPlannedRun({
          orgId,
          namespaceId,
          graph,
          target,
          promptVersion,
          maxInputChars,
          resolved,
          createdBy: input.createdBy,
        }),
      );
    }
    return runs;
  }

  /** Auto-trigger from `passage.created`: only the graph owning that namespace is targeted. */
  async triggerVersion(input: {
    orgId: Id;
    namespaceId: Id;
    versionId: Id;
    createdBy?: Id;
  }): Promise<ExtractionRun | undefined> {
    const graph = await findGraphByNamespace(this.directory, input.orgId, input.namespaceId);
    if (graph === undefined) {
      return undefined;
    }
    const target = await this.repository.findVersionTarget({ ...input, graphId: graph.id });
    if (target === undefined) {
      return undefined;
    }
    const resolved = await this.resolveProfile(input.orgId, undefined);
    return this.createPlannedRun({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      graph,
      target,
      promptVersion: PROMPT_VERSION,
      maxInputChars: DEFAULT_MAX_INPUT_CHARS,
      resolved,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    });
  }

  /** Requeues only failed/budget-skipped blocks; succeeded output is preserved. */
  async retry(orgId: Id, publicId: string): Promise<ExtractionRun> {
    const run = await this.repository.findRun(orgId, publicId);
    if (run === undefined) {
      throw new AppError("not_found", 404, "extraction run not found");
    }
    const prepared = await this.repository.prepareRetry(run.id);
    if (prepared.kind !== "ok") {
      throw new AppError("extraction_run_not_retryable", 409, "extraction_run_not_retryable");
    }
    for (const block of prepared.requeued) {
      await this.enqueuer.submit({
        orgId,
        runId: run.id,
        blockIndex: block.blockIndex,
        inputHash: block.inputHash,
        attempt: block.attempt,
      });
    }
    return prepared.run;
  }

  async list(
    orgId: Id,
    graphPublicId: string,
    input: { cursor?: Id; limit: number },
  ): Promise<{ items: ExtractionRun[]; nextCursor: string | null }> {
    const graph = await this.directory.find(orgId, graphPublicId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    return this.repository.listRuns({ orgId, graphId: graph.id, ...input });
  }

  async get(orgId: Id, publicId: string): Promise<ExtractionRun> {
    const run = await this.repository.findRun(orgId, publicId);
    if (run === undefined) {
      throw new AppError("not_found", 404, "extraction run not found");
    }
    return run;
  }

  async candidates(orgId: Id, publicId: string): Promise<Candidate[]> {
    const run = await this.get(orgId, publicId);
    return this.repository.listCandidates(run.id);
  }

  private async createPlannedRun(input: {
    orgId: Id;
    namespaceId: Id;
    graph: ExtractionGraph;
    target: VersionTarget;
    promptVersion: string;
    maxInputChars: number;
    resolved: ResolvedProfile;
    createdBy?: Id;
  }): Promise<ExtractionRun> {
    const passages = (
      await this.repository.passagesForVersion(input.target.versionId)
    ).filter((passage) => passage.content.trim() !== "");
    const vocabulary = await this.options.ontology.read(input.graph.ontologyId);
    const plan = planExtractionRun({
      passages,
      vocabulary,
      maxInputChars: input.maxInputChars,
    });
    const snapshot = buildRunSnapshot({
      target: input.target,
      plan,
      promptVersion: input.promptVersion,
      pipelineVersion: PIPELINE_VERSION,
      maxInputChars: input.maxInputChars,
      requestedProfilePublicId: input.resolved.requestedPublicId,
      profile: input.resolved.profile,
      provider: input.resolved.provider,
    });
    const { run, created } = await this.repository.createRun({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      graphId: input.graph.id,
      documentId: input.target.documentId,
      documentVersionId: input.target.versionId,
      pipelineVersion: PIPELINE_VERSION,
      promptVersion: input.promptVersion,
      modelProfileId: input.resolved.profile?.id ?? null,
      effectiveOntologyVersionId: input.target.effectiveOntologyVersionId,
      maxInputChars: input.maxInputChars,
      runSnapshot: snapshot,
      blocks: plan.blocks,
      ...(passages.length === 0 ? { status: "succeeded" as const, error: "no_passages" } : {}),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    });
    if (created && run.status === "queued") {
      for (const block of plan.blocks) {
        if (block.status !== "queued") {
          continue;
        }
        await this.enqueuer.submit({
          orgId: input.orgId,
          runId: run.id,
          blockIndex: block.blockIndex,
          inputHash: block.inputHash,
          attempt: 1,
        });
      }
    }
    return run;
  }

  private async resolveProfile(orgId: Id, publicId: string | undefined): Promise<ResolvedProfile> {
    const directory = this.options.modelProfiles;
    const warn = this.options.warn;
    if (publicId !== undefined) {
      if (directory === undefined) {
        warn?.(`model profile directory unavailable; requested profile ${publicId} unresolved`);
        return { profile: null, provider: null, requestedPublicId: publicId };
      }
      const profile = await directory.getProfile(orgId, publicId);
      if (profile === undefined || profile.status !== "active") {
        throw new AppError("model_profile_not_found", 404, "model_profile_not_found");
      }
      if (profile.scene !== "extraction") {
        throw new AppError("model_profile_scene_mismatch", 400, "model_profile_scene_mismatch");
      }
      return this.withProvider(orgId, profile);
    }
    const profile = directory === undefined ? undefined : await directory.primaryProfile(orgId, "extraction");
    if (profile === undefined) {
      warn?.("no primary extraction model profile resolved; model fields recorded as unresolved");
      return { profile: null, provider: null, requestedPublicId: null };
    }
    return this.withProvider(orgId, profile);
  }

  private async withProvider(orgId: Id, profile: ExtractionModelProfile): Promise<ResolvedProfile> {
    const provider = await this.options.modelProfiles?.getProviderById(orgId, profile.providerId);
    if (provider === undefined) {
      this.options.warn?.(`provider ${profile.providerId} unavailable; model fields recorded as unresolved`);
      return { profile, provider: null, requestedPublicId: null };
    }
    return { profile, provider, requestedPublicId: null };
  }
}

function graphNamespaceId(graph: { namespaceId?: Id }): Id {
  const namespaceId = graph.namespaceId;
  if (namespaceId === undefined || namespaceId <= 0) {
    throw new AppError("internal_error", 500, "graph namespace missing");
  }
  return namespaceId;
}

async function findGraphByNamespace(
  directory: GraphDirectory,
  orgId: Id,
  namespaceId: Id,
): Promise<ExtractionGraph | undefined> {
  if (directory.findByNamespace !== undefined) {
    return directory.findByNamespace(orgId, namespaceId);
  }
  if (directory.findBySpace !== undefined) {
    return directory.findBySpace(orgId, namespaceId);
  }
  throw new Error("graph directory missing namespace lookup");
}