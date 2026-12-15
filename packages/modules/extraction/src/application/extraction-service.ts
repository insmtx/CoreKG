import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Candidate, ExtractionRun } from "../domain/extraction.js";
import type { ExtractionEnqueuer } from "./extraction-enqueuer.js";
import { PIPELINE_VERSION, PROMPT_VERSION } from "./extraction-enqueuer.js";
import type { ExtractionGraph, ExtractionRepository, GraphDirectory } from "./ports.js";

export class ExtractionService {
  constructor(
    private readonly repository: ExtractionRepository,
    private readonly directory: GraphDirectory,
    private readonly enqueuer: ExtractionEnqueuer,
  ) {}

  /** Queues one run per parsed document version; replays return the existing run. */
  async trigger(
    orgId: Id,
    graphPublicId: string,
    input: { documentIds: string[] | undefined; createdBy: Id },
  ): Promise<ExtractionRun[]> {
    const graph = await this.directory.find(orgId, graphPublicId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    const namespaceId = graphNamespaceId(graph);
    const targets = await this.repository.resolveVersionTargets({
      orgId,
      namespaceId,
      documentPublicIds: input.documentIds,
    });
    const runs: ExtractionRun[] = [];
    for (const target of targets) {
      const { run, created } = await this.repository.createRun({
        orgId,
        namespaceId,
        graphId: graph.id,
        documentId: target.documentId,
        documentVersionId: target.versionId,
        pipelineVersion: PIPELINE_VERSION,
        promptVersion: PROMPT_VERSION,
        createdBy: input.createdBy,
      });
      if (created) {
        await this.enqueuer.submit({
          orgId,
          graphId: graph.id,
          versionId: target.versionId,
          runId: run.id,
        });
      }
      runs.push(run);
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
    const graph = await findGraphByNamespace(
      this.directory,
      input.orgId,
      input.namespaceId,
    );
    if (graph === undefined) {
      return undefined;
    }
    const target = await this.repository.findVersionTarget(input);
    if (target === undefined) {
      return undefined;
    }
    const { run, created } = await this.repository.createRun({
      orgId: input.orgId,
      namespaceId: input.namespaceId,
      graphId: graph.id,
      documentId: target.documentId,
      documentVersionId: target.versionId,
      pipelineVersion: PIPELINE_VERSION,
      promptVersion: PROMPT_VERSION,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    });
    if (created) {
      await this.enqueuer.submit({
        orgId: input.orgId,
        graphId: graph.id,
        versionId: target.versionId,
        runId: run.id,
      });
    }
    return run;
  }

  async list(orgId: Id, graphPublicId: string, limit: number): Promise<ExtractionRun[]> {
    const graph = await this.directory.find(orgId, graphPublicId);
    if (graph === undefined) {
      throw new AppError("not_found", 404, "graph not found");
    }
    return this.repository.listRuns({ orgId, graphId: graph.id, limit });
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
}

function graphNamespaceId(graph: { namespaceId?: Id; spaceId?: Id }): Id {
  const namespaceId = graph.namespaceId ?? graph.spaceId;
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
