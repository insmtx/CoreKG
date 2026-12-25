import { describe, expect, it } from "vitest";
import { createServer } from "@corekg/framework";
import { RunService } from "../src/application/run-service.js";
import type { PipelineRepository } from "../src/application/ports.js";
import { registerRunRoutes } from "../src/interfaces/run.routes.js";

const run = {
  id: 7,
  publicId: "run1",
  orgId: 1,
  namespaceId: 2,
  documentId: 3,
  documentVersionId: 4,
  profileId: 5,
  profileVersion: 1,
  status: "succeeded" as const,
  currentStep: 1,
  error: "",
  origin: "initial" as const,
  idempotencyKey: "initial",
  fenceToken: 1,
  planSnapshot: {},
  startedAt: new Date("2026-01-01T00:00:00.000Z"),
  finishedAt: new Date("2026-01-01T00:00:01.000Z"),
};

const runRow = {
  run,
  profilePublicId: "pf1",
  profileName: "默认流程",
  documentPublicId: "doc1",
  documentTitle: "a.txt",
};

const documentVersionArtifact = {
  key: "document_version",
  type: "corekg.document.version",
  schema_version: "1.0",
  cardinality: "one",
  value: { document_version_id: "4", document_id: "3", content_kind: "text", actor_id: 0 },
};

const irArtifact = {
  key: "ir",
  type: "corekg.document.ir",
  schema_version: "1.0",
  cardinality: "one",
  value: { ir_uri: "file:///ir.json" },
};

const steps = [
  {
    id: 11,
    publicId: "step1",
    runId: 7,
    orgId: 1,
    namespaceId: 2,
    stepNo: 1,
    kind: "parser" as const,
    plugin: "parser-router",
    pluginVersion: "1.0.0",
    config: { chain: ["plaintext"] },
    configHash: "abc",
    status: "succeeded" as const,
    input: { document_version: documentVersionArtifact },
    output: { ir: irArtifact },
    error: "",
    startedAt: new Date("2026-01-01T00:00:00.000Z"),
    finishedAt: new Date("2026-01-01T00:00:02.500Z"),
    attemptCount: 1,
  },
];

function repository(
  overrides: Partial<Record<"listRuns" | "findRunDetail", unknown>> = {},
): PipelineRepository {
  return {
    findRunByPublicId: async (namespaceId: number, publicId: string) =>
      namespaceId === 2 && publicId === "run1" ? run : undefined,
    findRunDetail: async (namespaceId: number, publicId: string) =>
      namespaceId === 2 && publicId === "run1" ? runRow : undefined,
    listRuns: async (input: { status?: string }) => ({
      items: input.status === "failed" ? [] : [runRow],
      total: input.status === "failed" ? 0 : 1,
    }),
    findSteps: async () => steps,
    ...overrides,
  } as unknown as PipelineRepository;
}

function app(repo: PipelineRepository = repository()) {
  const server = createServer({
    service: "pipeline-run-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerRunRoutes(server, {
    service: new RunService(repo),
    authenticator: {
      authenticate: async () => {},
      principalOf: () => ({ kind: "user", userId: 1, orgId: 1 }),
    },
    spaces: {
      resolve: async () => [2],
      publicIds: async () => new Map([[2, "sp1"]]),
    },
    authorizer: {
      require: async ({ namespaceId }) => {
        if (namespaceId !== 2) {
          const { AppError } = await import("@corekg/framework");
          throw new AppError("forbidden", 403, "forbidden");
        }
      },
    },
  });
  return server;
}

describe("pipeline run routes", () => {
  it("returns run summary and ordered steps scoped to the space", async () => {
    const server = app();
    const response = await server.inject({
      method: "GET",
      url: "/v3/pipeline-runs/run1?namespace_id=sp1",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: "run1",
      status: "succeeded",
      profile_id: "pf1",
      profile_name: "默认流程",
      profile_version: 1,
      document_id: "doc1",
      document_title: "a.txt",
      steps: [
        {
          id: "step1",
          step_no: 1,
          kind: "parser",
          plugin: "parser-router",
          config_hash: "abc",
          status: "succeeded",
          duration_ms: 2500,
          attempt_count: 1,
          attempts: [],
          artifacts: { input: [documentVersionArtifact], output: [irArtifact] },
        },
      ],
    });
    await server.close();
  });

  it("lists runs with filters and pagination", async () => {
    const server = app();
    const response = await server.inject({
      method: "GET",
      url: "/v3/pipeline-runs?namespace_id=sp1&status=succeeded&profile_id=pf1&document_id=doc1&limit=10&offset=0",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        {
          id: "run1",
          status: "succeeded",
          current_step: 1,
          error: "",
          profile_id: "pf1",
          profile_name: "默认流程",
          profile_version: 1,
          document_id: "doc1",
          document_title: "a.txt",
          started_at: "2026-01-01T00:00:00.000Z",
          finished_at: "2026-01-01T00:00:01.000Z",
        },
      ],
      total: 1,
      offset: 0,
      limit: 10,
    });
    const empty = await server.inject({
      method: "GET",
      url: "/v3/pipeline-runs?namespace_id=sp1&status=failed",
    });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ items: [], total: 0, offset: 0, limit: 20 });
    await server.close();
  });

  it("rejects invalid list query parameters with 400", async () => {
    const server = app();
    for (const query of [
      "status=bogus",
      "limit=0",
      "limit=101",
      "offset=-1",
    ]) {
      const response = await server.inject({
        method: "GET",
        url: `/v3/pipeline-runs?namespace_id=sp1&${query}`,
      });
      expect(response.statusCode).toBe(400);
    }
    await server.close();
  });

  it("requires namespace_id and rejects missing runs", async () => {
    const server = app();
    const missingSpace = await server.inject({
      method: "GET",
      url: "/v3/pipeline-runs/run1",
    });
    expect(missingSpace.statusCode).toBe(400);
    const missingRun = await server.inject({
      method: "GET",
      url: "/v3/pipeline-runs/nope?namespace_id=sp1",
    });
    expect(missingRun.statusCode).toBe(404);
    await server.close();
  });
});
