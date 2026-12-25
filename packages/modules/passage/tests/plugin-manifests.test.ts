import { describe, expect, it } from "vitest";
import { ARTIFACTS } from "@corekg/contracts";
import type { StepArtifact, StepRequest } from "@corekg/framework";
import {
  createExcelPublishHandler,
  excelPublishManifest,
} from "../src/plugins/excel-publish-plugin.js";
import { passageIndexManifest } from "../src/plugins/index-plugin.js";
import { passagePublishManifest } from "../src/plugins/publish-plugin.js";

const documentVersionArtifact: StepArtifact = {
  key: "document_version",
  type: ARTIFACTS.documentVersion.type,
  schema_version: "1.0",
  cardinality: "one",
  value: { document_version_id: "42", document_id: "3", content_kind: "excel", actor_id: 0 },
};

const excelStep: StepRequest = {
  runId: "7",
  stepId: "14",
  stepNo: 2,
  attemptNo: 1,
  orgId: 1,
  namespaceId: 2,
  kind: "publisher",
  plugin: "excel.publish",
  pluginVersion: "1.0.0",
  config: {},
  inputs: { document_version: documentVersionArtifact },
};

describe("built-in stage manifests", () => {
  it("declares passage.index with ir input and passages output", () => {
    expect(passageIndexManifest).toMatchObject({
      key: "passage.index",
      version: "1.0.0",
      kinds: ["index"],
      stage: true,
      supports: ["text"],
      inputs: [ARTIFACTS.ir],
      outputs: [ARTIFACTS.passages],
    });
  });

  it("declares passage.publish as a text publisher", () => {
    expect(passagePublishManifest).toMatchObject({
      key: "passage.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      stage: true,
      supports: ["text"],
      inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages],
      outputs: [ARTIFACTS.publishedVersion],
    });
  });

  it("declares excel.publish as an excel publisher", () => {
    expect(excelPublishManifest).toMatchObject({
      key: "excel.publish",
      version: "1.0.0",
      kinds: ["publisher"],
      stage: true,
      supports: ["excel"],
      inputs: [ARTIFACTS.documentVersion, ARTIFACTS.ir],
      outputs: [ARTIFACTS.publishedVersion],
    });
    expect(excelPublishManifest.configSchema.safeParse({}).success).toBe(true);
    expect(excelPublishManifest.configSchema.safeParse({ extra: true }).success).toBe(false);
  });
});

describe("excel.publish plugin", () => {
  it("publishes through PassageService and returns the published_version artifact", async () => {
    const calls: unknown[] = [];
    const handler = createExcelPublishHandler({
      service: {
        publishVersion: async (input) => {
          calls.push(input);
        },
      },
    });
    const result = await handler.handle(excelStep);
    expect(calls).toEqual([
      { versionId: 42, actorId: 0, pipeline: { runId: 7, stepNo: 2, attemptNo: 1 } },
    ]);
    expect(result).toEqual({
      status: "completed",
      artifacts: [
        {
          key: "published_version",
          type: ARTIFACTS.publishedVersion.type,
          schema_version: "1.0",
          cardinality: "one",
          value: { version_id: "42", run_id: "7" },
        },
      ],
    });
  });

  it("propagates publishVersion errors to the dispatcher", async () => {
    const handler = createExcelPublishHandler({
      service: {
        publishVersion: async () => {
          throw new Error("version_not_indexed");
        },
      },
    });
    await expect(handler.handle(excelStep)).rejects.toThrow("version_not_indexed");
  });
});
