import type { EventEnvelope } from "@corekg/contracts";
import type {
  ConsumerRegistry,
  PluginKind,
  PluginRegistry,
  StepRequest,
} from "@corekg/framework";

/** `pipeline.step.requested` payload, validated by the contracts event registry. */
interface StepRequestedPayload {
  run_id: string;
  step_id: string;
  step_no: number;
  kind: string;
  plugin: string;
  plugin_version: string;
  config?: unknown;
}

/**
 * Routes `pipeline.step.requested` to the registered plugin handler.
 * Throwing on an unknown plugin leaves the outbox marker unacked so delivery retries
 * and, once retries are exhausted, the event dead-letters instead of silently vanishing.
 */
export function registerPipelineDispatcher(
  consumers: ConsumerRegistry,
  plugins: PluginRegistry,
): void {
  consumers.register("pipeline.step.requested", "pipeline-dispatcher", async (event) => {
    const payload = event.payload as StepRequestedPayload;
    const key = `${payload.plugin}@${payload.plugin_version}`;
    const entry = plugins.get(key);
    if (entry === undefined) throw new Error(`unknown plugin ${key}`);
    await entry.handler.handle(toStepRequest(event));
  });
}

function toStepRequest(event: EventEnvelope): StepRequest {
  const payload = event.payload as StepRequestedPayload;
  return {
    runId: Number(payload.run_id),
    stepId: Number(payload.step_id),
    stepNo: payload.step_no,
    orgId: Number(event.org_id),
    spaceId: Number(event.space_id),
    kind: payload.kind as PluginKind,
    plugin: payload.plugin,
    pluginVersion: payload.plugin_version,
    config: payload.config ?? {},
    // shortcut: v1 dispatcher passes inputs: [] — handlers resolve artifact refs from the DB/job payload; add step.input_ref wiring when artifacts become event-borne.
    inputs: [],
  };
}
