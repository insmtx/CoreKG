import { ARTIFACTS } from "@corekg/contracts";
import {
  AppError,
  type PluginHandler,
  type PluginManifest,
  type PluginStepResult,
  type StepRequest,
} from "@corekg/framework";
import { z } from "zod";
import type { PassageService } from "../application/passage-service.js";

export const PASSAGE_PUBLISH_VERSION = "1.0.0";

export const passagePublishManifest: PluginManifest = {
  key: "passage.publish",
  version: PASSAGE_PUBLISH_VERSION,
  kinds: ["publisher"],
  configSchema: z.strictObject({}),
  inputs: [ARTIFACTS.documentVersion, ARTIFACTS.passages],
  outputs: [ARTIFACTS.publishedVersion],
  supports: ["text"],
  stage: true,
  defaultEnabled: true,
};

export interface PassagePublishHandlerDeps {
  service: Pick<PassageService, "publishVersion">;
  now?: () => Date;
}

export function createPassagePublishHandler(
  deps: PassagePublishHandlerDeps,
): PluginHandler {
  return createPublisherHandler(deps);
}

/** Shared version-publish handler; the manifest decides which plugin key it runs under. */
export function createPublisherHandler(deps: PassagePublishHandlerDeps): PluginHandler {
  return {
    async handle(step: StepRequest): Promise<PluginStepResult> {
      const version = documentVersionOf(step.inputs);
      if (version === undefined) {
        throw new AppError(
          "document_version_required",
          400,
          "document_version_required",
        );
      }
      await deps.service.publishVersion({
        versionId: version.versionId,
        actorId: version.actorId,
        pipeline: {
          runId: Number(step.runId),
          stepNo: step.stepNo,
          attemptNo: step.attemptNo,
        },
      });
      return {
        status: "completed",
        artifacts: [
          {
            key: ARTIFACTS.publishedVersion.key,
            type: ARTIFACTS.publishedVersion.type,
            schema_version: ARTIFACTS.publishedVersion.schemaVersion,
            cardinality: ARTIFACTS.publishedVersion.cardinality,
            value: { version_id: String(version.versionId), run_id: step.runId },
          },
        ],
      };
    },
  };
}

function documentVersionOf(
  inputs: unknown,
): { versionId: number; actorId: number } | undefined {
  if (typeof inputs !== "object" || inputs === null) {
    return undefined;
  }
  const artifact = (inputs as Record<string, unknown>).document_version;
  if (typeof artifact !== "object" || artifact === null) {
    return undefined;
  }
  const value = (artifact as Record<string, unknown>).value;
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const raw = record.document_version_id ?? record.version_id;
  const versionId = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(versionId) || versionId <= 0) {
    return undefined;
  }
  const actor = Number(record.actor_id ?? 0);
  return { versionId, actorId: Number.isInteger(actor) ? actor : 0 };
}
