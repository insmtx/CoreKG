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
  spaceId: 2,
  documentId: 3,
  documentVersionId: 4,
  profileId: 5,
  profileVersion: 1,
  status: "succeeded" as const,
  currentStep: 1,
  error: "",
  startedAt: new Date("2026-01-01T00:00:00.000Z"),
  finishedAt: new Date("2026-01-01T00:00:01.000Z"),
};

const repository = {
  findRunByPublicId: async (namespaceId: number, publicId: string) =>
    namespaceId === 2 && publicId === "run1" ? run : undefined,
  findSteps: async () => [
    {
      id: 11,
      publicId: "step1",
      runId: 7,
      orgId: 1,
      namespaceId: 2,
      spaceId: 2,
      stepNo: 1,
      kind: "parser" as const,
      plugin: "parser-router",
      pluginVersion: "1.0.0",
      config: { chain: ["plaintext"] },
      configHash: "abc",
      status: "succeeded" as const,
      input: { document_version_id: "4" },
      output: { ir_uri: "file:///ir.json" },
      error: "",
    },
  ],
} as unknown as PipelineRepository;

function app() {
  const server = createServer({
    service: "pipeline-run-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerRunRoutes(server, {
    service: new RunService(repository),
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
  it("returns run and ordered steps scoped to the space", async () => {
    const server = app();
    const response = await server.inject({
      method: "GET",
      url: "/v3/pipeline-runs/run1?namespace_id=sp1",
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: "run1",
      status: "succeeded",
      steps: [
        {
          id: "step1",
          step_no: 1,
          kind: "parser",
          plugin: "parser-router",
          config_hash: "abc",
          status: "succeeded",
        },
      ],
    });
    await server.close();
  });

  it("requires space_id and rejects missing runs", async () => {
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
