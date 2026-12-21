import type { EventEnvelope } from "@corekg/contracts";
import {
  InProcessPluginHost,
  allowAllPluginGate,
  createId,
  getRequestContext,
  withTransaction,
  type ConsumerRegistry,
  type Db,
  type NamespacePluginGate,
  type OutboxWriter,
  type PluginHost,
  type PluginRegistry,
  type StepRequest,
} from "@corekg/framework";
import type { PipelineRepository, Trx } from "./ports.js";

const pluginKeyOf = (plugin: string): string => plugin.split("@")[0] ?? plugin;

export interface PipelineDispatcherDeps {
  db: Db;
  repository: PipelineRepository;
  outbox: OutboxWriter;
  host?: PluginHost;
  gate?: NamespacePluginGate;
  now?: () => Date;
}

export function registerPipelineDispatcher(
  consumers: ConsumerRegistry,
  plugins: PluginRegistry,
  deps: PipelineDispatcherDeps,
): void {
  const host = deps.host ?? new InProcessPluginHost();
  const gate = deps.gate ?? allowAllPluginGate;
  const now = deps.now ?? (() => new Date());

  consumers.register("pipeline.step.requested", "pipeline-dispatcher", async (event) => {
    const payload = event.payload as {
      run_id?: string;
      step_id?: string;
      step_no?: number;
      kind?: StepRequest["kind"];
      plugin?: string;
      plugin_version?: string;
      config?: unknown;
      inputs?: unknown;
    };
    const runId = String(payload.run_id ?? "");
    const stepId = String(payload.step_id ?? "");
    const stepNo = Number(payload.step_no);
    const pluginName = String(payload.plugin ?? "");
    const pluginVersion = String(payload.plugin_version ?? "");
    const key = `${pluginName}@${pluginVersion}`;
    const failStep = async (message: string): Promise<void> => {
      await withTransaction(deps.db, async (trx) => {
        const updated = await deps.repository.markStepFailed(trx, Number(stepId), message);
        if (!updated) {
          return;
        }
        const failed: EventEnvelope = {
          event_id: createId(),
          event_type: "pipeline.step.failed",
          event_version: 1,
          aggregate_type: "pipeline_step",
          aggregate_id: stepId,
          aggregate_version: 1,
          org_id: event.org_id,
          namespace_id: event.namespace_id,
          occurred_at: now().toISOString(),
          trace_id: getRequestContext()?.traceId ?? createId(),
          payload: {
            run_id: runId,
            step_id: stepId,
            step_no: stepNo,
            error: message,
            retryable: false,
          },
        };
        await deps.outbox.append(trx, failed);
      });
    };
    const registered = plugins.get(key);
    if (registered === undefined) {
      await failStep(`unknown plugin ${key}`);
      return;
    }
    const gateKey = pluginKeyOf(pluginName);
    if (!(await gate.isEnabled(Number(event.namespace_id), gateKey))) {
      await failStep(`plugin_disabled:${gateKey}`);
      return;
    }
    const step: StepRequest = {
      runId,
      stepId,
      stepNo,
      orgId: Number(event.org_id),
      namespaceId: Number(event.namespace_id),
      kind: (payload.kind ?? registered.manifest.kinds[0]) as StepRequest["kind"],
      plugin: pluginName,
      pluginVersion,
      config: payload.config ?? {},
      inputs: payload.inputs ?? {},
    };
    await host.execute(registered.manifest, registered.handler, step);
  });
}

export type { Trx };
