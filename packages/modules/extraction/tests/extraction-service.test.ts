import { describe, expect, it } from "vitest";
import { ExtractionService } from "../src/application/extraction-service.js";
import type {
  ExtractionRepository,
  GraphDirectory,
  NewRunInput,
  VersionTarget,
} from "../src/application/ports.js";
import type { ExtractionRun } from "../src/domain/extraction.js";

const target: VersionTarget = {
  documentId: 30,
  documentPublicId: "doc30",
  versionId: 40,
  versionPublicId: "ver40",
};

function runOf(input: NewRunInput): ExtractionRun {
  return {
    id: 50,
    publicId: "run50",
    orgId: input.orgId,
    namespaceId: input.namespaceId,
    graphId: input.graphId,
    documentId: input.documentId,
    documentVersionId: input.documentVersionId,
    pipelineVersion: input.pipelineVersion,
    promptVersion: input.promptVersion,
    status: "queued",
    blockTotal: 0,
    blockDone: 0,
    failedBlocks: [],
    failures: [],
    error: "",
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

function repository(calls: {
  runInputs: NewRunInput[];
  resolveInputs: Array<{ orgId: number; namespaceId: number; documentPublicIds: string[] | undefined }>;
  versionInputs: Array<{ orgId: number; namespaceId: number; versionId: number }>;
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
      return [];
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
      return [];
    },
    async evidenceIdsForPassages() {
      return new Map();
    },
    async updateRun() {},
    async insertCandidates() {
      return 0;
    },
    async listCandidates() {
      return [];
    },
    async findCandidateByPublicId() {
      return undefined;
    },
    async listCandidatesForNamespace() {
      return [];
    },
    async setCandidateStatus() {},
  };
}

function service(directory: GraphDirectory, calls: Parameters<typeof repository>[0]) {
  const submitted: Array<{ graphId: number; versionId: number; runId: number }> = [];
  const extraction = new ExtractionService(repository(calls), directory, {
    async submit(input) {
      submitted.push({ graphId: input.graphId, versionId: input.versionId, runId: input.runId });
      return { created: true };
    },
  });
  return { extraction, submitted };
}

describe("ExtractionService namespace scope", () => {
  it("uses the graph namespace for trigger targets and runs", async () => {
    const calls = {
      runInputs: [] as NewRunInput[],
      resolveInputs: [] as Array<{
        orgId: number;
        namespaceId: number;
        documentPublicIds: string[] | undefined;
      }>,
      versionInputs: [] as Array<{ orgId: number; namespaceId: number; versionId: number }>,
    };
    const directory: GraphDirectory = {
      find: async () => ({ id: 5, orgId: 1, namespaceId: 2, spaceId: 99, ontologyId: 4, status: "active" }),
      findById: async () => undefined,
      findByNamespace: async () => undefined,
    };
    const { extraction } = service(directory, calls);

    await extraction.trigger(1, "graph5", { documentIds: ["doc30"], createdBy: 9 });

    expect(calls.resolveInputs).toEqual([
      { orgId: 1, namespaceId: 2, documentPublicIds: ["doc30"] },
    ]);
    expect(calls.runInputs[0]).toMatchObject({ orgId: 1, namespaceId: 2, graphId: 5 });
  });

  it("resolves triggerVersion through the namespace directory and run input", async () => {
    const calls = {
      runInputs: [] as NewRunInput[],
      resolveInputs: [] as Array<{
        orgId: number;
        namespaceId: number;
        documentPublicIds: string[] | undefined;
      }>,
      versionInputs: [] as Array<{ orgId: number; namespaceId: number; versionId: number }>,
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
    expect(calls.versionInputs).toEqual([{ orgId: 1, namespaceId: 2, versionId: 40 }]);
    expect(calls.runInputs[0]).toMatchObject({ orgId: 1, namespaceId: 2, graphId: 5 });
    expect(submitted).toEqual([{ graphId: 5, versionId: 40, runId: 50 }]);
  });
});
