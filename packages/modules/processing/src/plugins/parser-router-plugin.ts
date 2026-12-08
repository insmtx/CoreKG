import type { EventEnvelope } from "@corekg/contracts";
import {
  createId,
  PostgresOutboxWriter,
  withTransaction,
  type Db,
  type OutboxWriter,
  type PluginHandler,
  type PluginManifest,
  type StepRequest,
} from "@corekg/framework";
import { z } from "zod";
import { routeParser } from "../domain/parser-router.js";
import type { ParseService } from "../application/parse-service.js";
import type { StepVersionLookup } from "../application/ports.js";

export interface ParserRouterDeps {
  lookup: StepVersionLookup;
  parse: { enqueue: ParseService["enqueue"] };
  db: Db;
  outbox?: OutboxWriter;
}

/**
 * `chain` 是 profile 为该步骤配置的解析器白名单；实际解析器由版本 mime 决定。
 * 同一个插件同时服务 text 与 excel profile。
 */
export const parserRouterManifest: PluginManifest = {
  name: "parser-router",
  version: "1.0.0",
  kind: "parser",
  configSchema: z.object({ chain: z.array(z.string()).optional() }),
  inputs: ["source"],
  outputs: ["ir"],
  supports: ["text", "excel"],
};

export function createParserRouterHandler(deps: ParserRouterDeps): PluginHandler {
  return {
    async handle(step) {
      const version = await deps.lookup.versionForRun(step.runId);
      if (version === undefined) {
        await failStep(deps, step, "version_not_found");
        return;
      }
      const route = routeParser({ mimeType: version.mimeType, fileName: version.fileName });
      if (typeof route === "object") {
        await failStep(deps, step, `unsupported ${route.unsupported}`);
        return;
      }
      const chain = (step.config as { chain?: string[] } | undefined)?.chain;
      if (chain !== undefined && !chain.includes(route)) {
        await failStep(deps, step, `parser ${route} not in chain`);
        return;
      }
      await deps.parse.enqueue({
        orgId: version.orgId,
        spaceId: version.spaceId,
        versionId: version.versionId,
        mimeType: version.mimeType,
        fileName: version.fileName,
        runId: step.runId,
        stepId: step.stepId,
        stepNo: step.stepNo,
        parser: route,
      });
    },
  };
}

/**
 * A rejected step is a terminal business outcome, not a delivery error: throwing
 * would make the outbox redeliver `step.requested` and duplicate this event.
 */
async function failStep(deps: ParserRouterDeps, step: StepRequest, error: string): Promise<void> {
  const event: EventEnvelope = {
    event_id: createId(),
    event_type: "pipeline.step.failed",
    event_version: 1,
    aggregate_type: "pipeline_step",
    aggregate_id: String(step.stepId),
    aggregate_version: 1,
    org_id: String(step.orgId),
    space_id: String(step.spaceId),
    occurred_at: new Date().toISOString(),
    trace_id: createId(),
    payload: {
      run_id: String(step.runId),
      step_no: step.stepNo,
      error,
      retryable: false,
    },
  };
  const outbox = deps.outbox ?? new PostgresOutboxWriter();
  await withTransaction(deps.db, (trx) => outbox.append(trx, event));
}
