import type { EventEnvelope } from "@corekg/contracts";
import {
  AppError,
  InProcessPluginHost,
  createId,
  getRequestContext,
  withTransaction,
  type ConsumerRegistry,
  type Db,
  type OutboxWriter,
  type PluginHost,
  type PluginRegistry,
  type StepRequest,
} from "@corekg/framework";
import type { PipelineRepository, Trx } from "./ports.js";

export interface PipelineDispatcherDeps {
  db: Db;
  repository: PipelineRepository;
  outbox: OutboxWriter;
  host?: PluginHost;
  now?: () => Date;
}

export function registerPipelineDispatcher(
  consumers: ConsumerRegistry,
  plugins: PluginRegistry,
  deps: PipelineDispatcherDeps,
): void {
  const host = deps.host ?? new InProcessPluginHost();
  const now = deps.now ?? (() => new Date());

  consumers.register("pipeline.step.requested", "pipeline-dispatcher", async (event) => {
    const payload = event.payload as {
      run_id?: string;
      step_id?: string;
      step_no?: number;
      attempt_no?: number;
      kind?: StepRequest["kind"];
      plugin?: string;
      plugin_version?: string;
      config?: unknown;
      inputs?: unknown;
    };
    const runId = String(payload.run_id ?? "");
    const stepId = String(payload.step_id ?? "");
    const stepNo = Number(payload.step_no);
    if (!Number.isInteger(stepNo) || stepNo <= 0) {
      return;
    }
    const parsedAttemptNo =
      typeof payload.attempt_no === "number" &&
      Number.isInteger(payload.attempt_no) &&
      payload.attempt_no > 0
        ? payload.attempt_no
        : undefined;
    // Execution keeps the legacy default; the failure guard only trusts a valid attempt.
    const attemptNo = parsedAttemptNo ?? 1;
    const pluginName = String(payload.plugin ?? "");
    const pluginVersion = String(payload.plugin_version ?? "");
    const key = `${pluginName}@${pluginVersion}`;
    const appendStepEvent = async (
      trx: Parameters<Parameters<typeof withTransaction>[1]>[0],
      eventType: "pipeline.step.completed" | "pipeline.step.failed",
      extra: Record<string, unknown>,
    ): Promise<void> => {
      const envelope: EventEnvelope = {
        event_id: createId(),
        event_type: eventType,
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
          attempt_no: attemptNo,
          ...extra,
        },
      };
      await deps.outbox.append(trx, envelope);
    };
    const failStep = async (message: string): Promise<void> => {
      await withTransaction(deps.db, async (trx) => {
        const updated = await deps.repository.markStepFailed(
          trx,
          Number(stepId),
          message,
          parsedAttemptNo,
        );
        if (!updated) {
          return;
        }
        await appendStepEvent(trx, "pipeline.step.failed", {
          error: message,
          retryable: false,
        });
      });
    };
    const registered = plugins.get(key);
    if (registered === undefined) {
      await failStep(`handler_unavailable:${key}`);
      return;
    }
    const step: StepRequest = {
      runId,
      stepId,
      stepNo,
      attemptNo,
      orgId: Number(event.org_id),
      namespaceId: Number(event.namespace_id),
      kind: (payload.kind ?? registered.manifest.kinds[0]) as StepRequest["kind"],
      plugin: pluginName,
      pluginVersion,
      config: payload.config ?? {},
      inputs: payload.inputs ?? {},
    };
    let result;
    try {
      result = await host.execute(registered.manifest, registered.handler, step);
    } catch (error) {
      // AppError codes (e.g. run_superseded) are the stable failure vocabulary.
      const message =
        error instanceof AppError
          ? error.code
          : error instanceof Error
            ? error.message
            : String(error);
      await failStep(message);
      return;
    }
    if (result.status === "accepted") {
      // Async handlers report completion later via their own step events.
      return;
    }
    await withTransaction(deps.db, async (trx) => {
      await appendStepEvent(trx, "pipeline.step.completed", {
        artifacts: result.artifacts,
        plugin: pluginName,
        plugin_version: pluginVersion,
      });
    });
  });
}

export type { Trx };
