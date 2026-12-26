import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import { ExtractionRunner } from "../src/application/extraction-runner.js";
import type { ExtractionRunnerDeps } from "../src/application/extraction-runner.js";
import type { ExtractionRun } from "../src/domain/extraction.js";

const run = {
  id: 5,
  orgId: 1,
  namespaceId: 2,
  graphId: 3,
  documentId: 4,
  documentVersionId: 6,
  status: "queued",
} as ExtractionRun;

function depsWith(access: ExtractionRunnerDeps["access"]) {
  const updates: Array<Record<string, unknown>> = [];
  const gatewayCalls: unknown[] = [];
  const deps: ExtractionRunnerDeps = {
    repository: {
      async findRunById() {
        return run;
      },
      async updateRun(_id: number, patch: Record<string, unknown>) {
        updates.push(patch);
      },
    } as unknown as ExtractionRunnerDeps["repository"],
    directory: {
      async findById() {
        return undefined;
      },
    } as unknown as ExtractionRunnerDeps["directory"],
    ontology: {} as ExtractionRunnerDeps["ontology"],
    gateway: {
      async chat(input: unknown) {
        gatewayCalls.push(input);
        return { content: "" };
      },
    } as unknown as ExtractionRunnerDeps["gateway"],
    evidence: {} as ExtractionRunnerDeps["evidence"],
    access,
  };
  return { deps, updates, gatewayCalls };
}

describe("extraction runner rechecks access before consuming a run", () => {
  it("stops with 403 when access was revoked, without touching the run or the model", async () => {
    const { deps, updates, gatewayCalls } = depsWith({
      requireRunnable: async () => {
        throw new AppError("permission_denied", 403, "namespace_not_accessible");
      },
    });
    const runner = new ExtractionRunner(deps);
    await expect(runner.run(run.id)).rejects.toMatchObject({ code: "permission_denied", status: 403 });
    expect(gatewayCalls).toHaveLength(0);
    expect(updates).toHaveLength(0);
  });

  it("passes the run's org, namespace and document to the recheck", async () => {
    const seen: Array<{ orgId: number; namespaceId: number; documentId: number }> = [];
    const { deps, updates } = depsWith({
      requireRunnable: async (input) => {
        seen.push(input);
      },
    });
    const runner = new ExtractionRunner(deps);
    // Graph lookup fails afterwards; the point is the recheck ran first with the run scope.
    await runner.run(run.id);
    expect(seen).toEqual([{ orgId: 1, namespaceId: 2, documentId: 4 }]);
    expect(updates).toEqual([{ status: "failed", error: "graph not found" }]);
  });
});
