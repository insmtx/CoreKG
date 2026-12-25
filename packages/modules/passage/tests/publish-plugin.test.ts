import { describe, expect, it } from "vitest";
import { ARTIFACTS } from "@corekg/contracts";
import { AppError, type StepArtifact, type StepRequest } from "@corekg/framework";
import {
  createPassagePublishHandler,
  passagePublishManifest,
} from "../src/plugins/publish-plugin.js";

const documentVersionArtifact: StepArtifact = {
  key: "document_version",
  type: ARTIFACTS.documentVersion.type,
  schema_version: "1.0",
  cardinality: "one",
  value: { document_version_id: "42", document_id: "3", content_kind: "text", actor_id: 0 },
};

const step: StepRequest = {
  runId: "7",
  stepId: "13",
  stepNo: 3,
  attemptNo: 1,
  orgId: 1,
  namespaceId: 2,
  kind: "publisher",
  plugin: "passage.publish",
  pluginVersion: "1.0.0",
  config: {},
  inputs: { document_version: documentVersionArtifact },
};

describe("passage.publish plugin", () => {
  it("declares a text publisher manifest with strict config validation", () => {
    expect(passagePublishManifest.key).toBe("passage.publish");
    expect(passagePublishManifest.kinds).toEqual(["publisher"]);
    expect(passagePublishManifest.defaultEnabled).toBe(true);
    expect(passagePublishManifest.supports).toEqual(["text"]);
    expect(passagePublishManifest.configSchema.safeParse({}).success).toBe(true);
    expect(passagePublishManifest.configSchema.safeParse({ extra: true }).success).toBe(false);
  });

  it("publishes with pipeline meta and returns the published_version artifact", async () => {
    const calls: unknown[] = [];
    const handler = createPassagePublishHandler({
      service: {
        publishVersion: async (input) => {
          calls.push(input);
        },
      },
    });
    const result = await handler.handle(step);
    expect(calls).toEqual([
      { versionId: 42, actorId: 0, pipeline: { runId: 7, stepNo: 3, attemptNo: 1 } },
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

  it("reads actor_id from the document_version artifact value", async () => {
    const calls: Array<{ actorId?: number }> = [];
    const handler = createPassagePublishHandler({
      service: {
        publishVersion: async (input) => {
          calls.push(input);
        },
      },
    });
    await handler.handle({
      ...step,
      inputs: {
        document_version: {
          ...documentVersionArtifact,
          value: { document_version_id: "42", actor_id: 9 },
        },
      },
    });
    expect(calls[0]!.actorId).toBe(9);
  });

  it("rejects with document_version_required when the artifact is missing", async () => {
    const handler = createPassagePublishHandler({
      service: {
        publishVersion: async () => {
          throw new Error("must not be called");
        },
      },
    });
    await expect(handler.handle({ ...step, inputs: {} })).rejects.toMatchObject({
      code: "document_version_required",
    });
    await expect(
      handler.handle({
        ...step,
        inputs: { document_version: { ...documentVersionArtifact, value: {} } },
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("propagates publishVersion errors to the dispatcher", async () => {
    const handler = createPassagePublishHandler({
      service: {
        publishVersion: async () => {
          throw new Error("version_not_indexed");
        },
      },
    });
    await expect(handler.handle(step)).rejects.toThrow("version_not_indexed");
  });
});
