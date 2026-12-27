import { describe, expect, it } from "vitest";
import { ExtractionService } from "../src/application/extraction-service.js";
import type {
  ExtractionRepository,
  GraphDirectory,
  NewRunInput,
  OntologyReader,
  PassageRecord,
  VersionTarget,
} from "../src/application/ports.js";
import type { ExtractionRun } from "../src/domain/extraction.js";

const target: VersionTarget = {
  documentId: 30,
  documentPublicId: "doc30",
  documentTitle: "Doc",
  versionId: 40,
  versionPublicId: "ver40",
  contentHash: "a".repeat(64),
  effectiveOntologyVersionId: null,
  effectiveOntologyPublicId: null,
  effectiveOntologyContentHash: null,
};

const passage: PassageRecord = {
  id: 60,
  publicId: "p60",
  content: "Alice works at Acme",
  tokenCount: 5,
  pageStart: null,
  blockRefs: [],
};

const ontology: OntologyReader = {
  read: async () => ({ classes: [], relations: [] }),
};

function runOf(input: NewRunInput): ExtractionRun {
  return {
    id: 50,
    publicId: "run50",
    orgId: input.orgId,
    namespaceId: input.namespaceId,
    graphId: input.graphId,
    documentId: input.documentId,
    documentPublicId: "doc30",
    documentVersionId: input.documentVersionId,
    documentVersionPublicId: "ver40",
    documentTitle: "Doc",
    pipelineVersion: input.pipelineVersion,
    promptVersion: input.promptVersion,
    modelProfileId: input.modelProfileId ?? null,
    modelProfilePublicId: null,
    effectiveOntologyVersionId: input.effectiveOntologyVersionId ?? null,
    effectiveOntologyPublicId: null,
    status: input.status ?? "queued",
    blockTotal: input.blocks?.length ?? 0,
    blockDone: 0,
    failedBlocks: [],
    failures: [],
    error: input.error ?? "",
    maxInputChars: input.maxInputChars ?? 200000,
    retryCount: 0,
    runSnapshot: input.runSnapshot ?? {},
    outputSnapshotRef: null,
    blocks: [],
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

function repository(calls: {
  runInputs: NewRunInput[];
  resolveInputs: Array<{
    orgId: number;
    namespaceId: number;
    graphId: number;
    documentPublicIds: string[] | undefined;
    versionPublicIds: string[] | undefined;
  }>;
  versionInputs: Array<{ orgId: number; namespaceId: number; graphId: number; versionId: number }>;
}): ExtractionRepository {
  return {
    async createRun(input) {
      calls.runInputs.push(input);
      return { run: runOf(input), created: true };
    },
    async findRun() {
      return undefined;
    },
    async findRunById() {
      return undefined;
    },
    async listRuns() {
      return { items: [], nextCursor: null };
    },
    async resolveVersionTargets(input) {
      calls.resolveInputs.push(input);
      return [target];
    },
    async findVersionTarget(input) {
      calls.versionInputs.push(input);
      return target;
    },
    async passagesForVersion() {
      return [passage];
    },
    async evidenceIdsForPassages() {
      return new Map();
    },
    async updateRun() {},
    async listBlocks() {
      return [];
    },
    async claimBlock() {
      return false;
    },
    async settleBlock() {},
    async refreshRun() {
      throw new Error("not used");
    },
    async prepareRetry() {
      return { kind: "not_retryable" };
    },
    async insertCandidates() {
      return 0;
    },
    async listCandidates() {
      return [];
    },
    async listCandidatesPage() {
      return { items: [], nextCursor: null };
    },
    async findCandidateByPublicId() {
      return undefined;
    },
    async findCandidateView() {
      return undefined;
    },
    async listCandidatesForNamespace() {
      return { items: [], nextCursor: null };
    },
    async setCandidateStatus() {},
    async setValidationErrors() {},
    async editCandidate() {
      throw new Error("not used");
    },
    async recordPublications() {},
    async listPublications() {
      return [];
    },
    async listSourceCandidates() {
      return [];
    },
    async evidenceByIds() {
      return new Map();
    },
  };
}

function service(directory: GraphDirectory, calls: Parameters<typeof repository>[0]) {
  const submitted: Array<{ orgId: number; runId: number; blockIndex: number; attempt: number }> = [];
  const extraction = new ExtractionService(
    repository(calls),
    directory,
    {
      async submit(input) {
        submitted.push({
          orgId: input.orgId,
          runId: input.runId,
          blockIndex: input.blockIndex,
          attempt: input.attempt,
        });
        return { created: true };
      },
    },
    { ontology },
  );
  return { extraction, submitted };
}

describe("ExtractionService namespace scope", () => {
  it("uses the graph namespace for trigger targets and runs", async () => {
    const calls = {
      runInputs: [] as NewRunInput[],
      resolveInputs: [] as Array<{
        orgId: number;
        namespaceId: number;
        graphId: number;
        documentPublicIds: string[] | undefined;
        versionPublicIds: string[] | undefined;
      }>,
      versionInputs: [] as Array<{ orgId: number; namespaceId: number; graphId: number; versionId: number }>,
    };
    const directory: GraphDirectory = {
      find: async () => ({ id: 5, orgId: 1, namespaceId: 2, ontologyId: 4, status: "active" }),
      findById: async () => undefined,
      findByNamespace: async () => undefined,
    };
    const { extraction } = service(directory, calls);

    await extraction.trigger(1, "graph5", {
      documentIds: ["doc30"],
      documentVersionIds: undefined,
      createdBy: 9,
    });

    expect(calls.resolveInputs).toEqual([
      { orgId: 1, namespaceId: 2, graphId: 5, documentPublicIds: ["doc30"], versionPublicIds: undefined },
    ]);
    expect(calls.runInputs[0]).toMatchObject({ orgId: 1, namespaceId: 2, graphId: 5 });
    expect(calls.runInputs[0]?.blocks).toHaveLength(1);
    expect(calls.runInputs[0]?.runSnapshot).toMatchObject({ schema_version: 1 });
  });

  it("resolves triggerVersion through the namespace directory and run input", async () => {
    const calls = {
      runInputs: [] as NewRunInput[],
      resolveInputs: [] as Array<{
        orgId: number;
        namespaceId: number;
        graphId: number;
        documentPublicIds: string[] | undefined;
        versionPublicIds: string[] | undefined;
      }>,
      versionInputs: [] as Array<{ orgId: number; namespaceId: number; graphId: number; versionId: number }>,
    };
    let namespaceLookup: [number, number] | undefined;
    const directory: GraphDirectory = {
      find: async () => undefined,
      findById: async () => undefined,
      async findByNamespace(orgId, namespaceId) {
        namespaceLookup = [orgId, namespaceId];
        return { id: 5, orgId, namespaceId, ontologyId: 4, status: "active" };
      },
    };
    const { extraction, submitted } = service(directory, calls);

    await extraction.triggerVersion({ orgId: 1, namespaceId: 2, versionId: 40 });

    expect(namespaceLookup).toEqual([1, 2]);
    expect(calls.versionInputs).toEqual([{ orgId: 1, namespaceId: 2, graphId: 5, versionId: 40 }]);
    expect(calls.runInputs[0]).toMatchObject({ orgId: 1, namespaceId: 2, graphId: 5 });
    expect(submitted).toEqual([{ orgId: 1, runId: 50, blockIndex: 0, attempt: 1 }]);
  });
});