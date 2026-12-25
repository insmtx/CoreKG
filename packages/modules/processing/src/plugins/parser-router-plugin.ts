import { ARTIFACTS } from "@corekg/contracts";
import {
  AppError,
  type PluginCatalog,
  type PluginHandler,
  type PluginManifest,
  type PluginStepResult,
  type StepRequest,
} from "@corekg/framework";
import { z } from "zod";
import {
  PARSERS,
  createParserResolver,
  type ParserName,
  type ParserResolver,
} from "../domain/parser-router.js";
import { PARSER_ROUTER_VERSION } from "../application/parse-service.js";
import type { ProcessingRepository } from "../application/ports.js";

export const parserRouterManifest: PluginManifest = {
  key: "parser-router",
  version: "1.0.0",
  kinds: ["parser"],
  configSchema: z.strictObject({
    chain: z.array(z.enum(PARSERS)).min(1),
  }),
  inputs: [ARTIFACTS.documentVersion],
  outputs: [ARTIFACTS.ir],
  supports: ["text", "excel"],
  stage: true,
  defaultEnabled: true,
};

export interface ParserRouterHandlerDeps {
  repository: Pick<ProcessingRepository, "findVersion" | "markUnsupported">;
  /** Custom catalog/resolver; defaults to the built-in parser plugin manifests. */
  catalog?: PluginCatalog;
  parserResolver?: ParserResolver;
  enqueue: (input: {
    orgId: number;
    namespaceId?: number;
    versionId: number;
    mimeType: string;
    fileName: string;
    pipeline: {
      runId: string;
      stepId: string;
      stepNo: number;
      attemptNo: number;
      chain: readonly ParserName[];
    };
  }) => Promise<{ enqueued: boolean; parser?: ParserName; error?: string }>;
}

export function createParserRouterHandler(deps: ParserRouterHandlerDeps): PluginHandler {
  const resolver =
    deps.parserResolver ??
    createParserResolver(deps.catalog ?? undefined);
  return {
    async handle(step: StepRequest): Promise<PluginStepResult> {
      const config = parserRouterManifest.configSchema.safeParse(step.config);
      if (!config.success) {
        throw new AppError("invalid_parser_config", 400, "invalid_parser_config");
      }
      const chain = (config.data as { chain: ParserName[] }).chain;
      const versionId = versionIdOf(step.inputs);
      if (versionId === undefined) {
        throw new AppError("document_version_required", 400, "document_version_required");
      }
      const version = await deps.repository.findVersion(versionId);
      if (version === undefined) {
        throw new AppError("version_not_found", 404, "version_not_found");
      }
      const resolved = resolver.resolve({ mimeType: version.mimeType, fileName: version.fileName });
      if ("unsupported" in resolved) {
        const error = `unsupported ${resolved.unsupported}`;
        await deps.repository.markUnsupported(versionId, error);
        throw new AppError(error, 422, error);
      }
      const route = resolved.name;
      if (!chain.includes(route)) {
        const error = `unsupported parser for chain: ${route}`;
        await deps.repository.markUnsupported(versionId, error);
        throw new AppError(error, 422, error);
      }
      const namespaceId = step.namespaceId;
      const result = await deps.enqueue({
        orgId: step.orgId,
        namespaceId: namespaceId,
        versionId,
        mimeType: version.mimeType,
        fileName: version.fileName,
        pipeline: {
          runId: step.runId,
          stepId: step.stepId,
          stepNo: step.stepNo,
          attemptNo: step.attemptNo,
          chain,
        },
      });
      if (result.error !== undefined) {
        await deps.repository.markUnsupported(versionId, result.error);
        throw new AppError(result.error, 422, result.error);
      }
      return { status: "accepted" };
    },
  };
}

function versionIdOf(inputs: unknown): number | undefined {
  if (typeof inputs !== "object" || inputs === null) {
    return undefined;
  }
  const record = inputs as Record<string, unknown>;
  const artifact = record.document_version;
  if (typeof artifact === "object" && artifact !== null) {
    const value = (artifact as Record<string, unknown>).value;
    if (typeof value === "object" && value !== null) {
      const fromArtifact = positiveInt(
        (value as Record<string, unknown>).document_version_id ??
          (value as Record<string, unknown>).version_id,
      );
      if (fromArtifact !== undefined) {
        return fromArtifact;
      }
    }
  }
  // Legacy flat inputs kept for callers that predate the artifact map.
  return positiveInt(record.document_version_id ?? record.version_id ?? record.versionId);
}

function positiveInt(raw: unknown): number | undefined {
  const parsed = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export { PARSER_ROUTER_VERSION };
