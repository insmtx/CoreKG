import type { EventEnvelope } from "@corekg/contracts";
import type {
  Db,
  OutboxWriter,
  PluginHandler,
  PluginManifest,
  StepRequest,
} from "@corekg/framework";
import { createId, getRequestContext, withTransaction } from "@corekg/framework";
import { z } from "zod";
import { routeParser, type ParserName } from "../domain/parser-router.js";
import { PARSER_ROUTER_VERSION } from "../application/parse-service.js";
import type { ProcessingRepository } from "../application/ports.js";

export const parserRouterManifest: PluginManifest = {
  name: "parser-router",
  version: "1.0.0",
  kind: "parser",
  configSchema: z.object({
    chain: z.array(z.enum(["mineru", "plaintext", "excel"])).min(1),
  }),
  inputs: ["document_version"],
  outputs: ["ir_uri"],
  supports: ["text", "excel"],
};

export interface ParserRouterHandlerDeps {
  db: Db;
  outbox: OutboxWriter;
  repository: Pick<ProcessingRepository, "findVersion" | "markUnsupported">;
  enqueue: (input: {
    orgId: number;
    namespaceId?: number;
    /** @deprecated use namespaceId */
    spaceId?: number;
    versionId: number;
    mimeType: string;
    fileName: string;
    pipeline: {
      runId: string;
      stepId: string;
      stepNo: number;
      chain: readonly ParserName[];
    };
  }) => Promise<{ enqueued: boolean; parser?: ParserName; error?: string }>;
  now?: () => Date;
}

export function createParserRouterHandler(deps: ParserRouterHandlerDeps): PluginHandler {
  const now = deps.now ?? (() => new Date());
  return {
    async handle(step: StepRequest): Promise<void> {
      const config = parserRouterManifest.configSchema.safeParse(step.config);
      if (!config.success) {
        await recordFailed(deps, step, "invalid_parser_config", now);
        return;
      }
      const chain = (config.data as { chain: ParserName[] }).chain;
      const versionId = versionIdOf(step.inputs);
      if (versionId === undefined) {
        await recordFailed(deps, step, "document_version_id_required", now);
        return;
      }
      const version = await deps.repository.findVersion(versionId);
      if (version === undefined) {
        await recordFailed(deps, step, "version_not_found", now);
        return;
      }
      const route = routeParser({ mimeType: version.mimeType, fileName: version.fileName });
      if (typeof route === "object") {
        const error = `unsupported ${route.unsupported}`;
        await deps.repository.markUnsupported(versionId, error);
        await recordFailed(deps, step, error, now);
        return;
      }
      if (!chain.includes(route)) {
        const error = `unsupported parser for chain: ${route}`;
        await deps.repository.markUnsupported(versionId, error);
        await recordFailed(deps, step, error, now);
        return;
      }
      const namespaceId = step.namespaceId ?? step.spaceId;
      const result = await deps.enqueue({
        orgId: step.orgId,
        namespaceId,
        spaceId: namespaceId,
        versionId,
        mimeType: version.mimeType,
        fileName: version.fileName,
        pipeline: {
          runId: step.runId,
          stepId: step.stepId,
          stepNo: step.stepNo,
          chain,
        },
      });
      if (result.error !== undefined) {
        await deps.repository.markUnsupported(versionId, result.error);
        await recordFailed(deps, step, result.error, now);
      }
    },
  };
}

function versionIdOf(inputs: unknown): number | undefined {
  if (typeof inputs !== "object" || inputs === null) {
    return undefined;
  }
  const record = inputs as Record<string, unknown>;
  const raw = record.document_version_id ?? record.version_id ?? record.versionId;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

async function recordFailed(
  deps: ParserRouterHandlerDeps,
  step: StepRequest,
  error: string,
  now: () => Date,
): Promise<void> {
  await withTransaction(deps.db, async (trx) => {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: "pipeline.step.failed",
      event_version: 1,
      aggregate_type: "pipeline_step",
      aggregate_id: step.stepId,
      aggregate_version: 1,
      org_id: String(step.orgId),
      namespace_id: String(step.namespaceId ?? step.spaceId),
      space_id: String(step.spaceId),
      occurred_at: now().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      payload: {
        run_id: step.runId,
        step_id: step.stepId,
        step_no: step.stepNo,
        error,
        retryable: false,
      },
    };
    await deps.outbox.append(trx, event);
  });
}

export { PARSER_ROUTER_VERSION };
