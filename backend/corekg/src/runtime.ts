import {
  ConsumerRegistry,
  JobRuntime,
  OutboxPublisher,
  PostgresJobQueue,
  type JobHandler,
  type ModuleDefinition,
} from "@corekg/framework";

export interface RuntimeModuleOptions {
  /** Empty in M1; document parsing and indexing register here later. */
  handlers?: Record<string, JobHandler>;
  /** Registers in-process consumers; empty means the outbox publisher stays idle. */
  consumers?: (registry: ConsumerRegistry) => void;
  queues?: string[];
  concurrency?: number;
}

/**
 * Wires the PG job queue and outbox publisher into an HTTP service. A runtime
 * with no handlers or consumers is constructed but not started, so it cannot
 * claim jobs it cannot run or mark events published with nobody listening.
 */
export function createRuntimeModule(options: RuntimeModuleOptions = {}): ModuleDefinition {
  const handlers = options.handlers ?? {};
  let runtime: JobRuntime | undefined;
  let publisher: OutboxPublisher | undefined;
  let registry: ConsumerRegistry | undefined;

  return {
    name: "runtime",
    register(_app, context) {
      if (context.db === undefined) {
        context.logger.warn("runtime module skipped: DATABASE_URL is not set");
        return;
      }
      const queue = new PostgresJobQueue(context.db);
      runtime = new JobRuntime({
        queue,
        workerId: `corekg-${process.pid}`,
        queues: options.queues ?? ["default"],
        handlers,
        ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
        onError: (error) => context.logger.warn({ err: error }, "job runtime error"),
      });
      registry = new ConsumerRegistry();
      options.consumers?.(registry);
      publisher = new OutboxPublisher({
        db: context.db,
        registry,
        onError: (error) => context.logger.warn({ err: error }, "outbox publisher error"),
      });
    },
    onInit(context) {
      const jobCount = Object.keys(handlers).length;
      if (runtime === undefined) {
        return;
      }
      if (jobCount === 0) {
        context.logger.info("job runtime idle: no handlers registered");
      } else {
        runtime.start();
      }
      if (registry !== undefined && registry.size === 0) {
        context.logger.info("outbox publisher idle: no consumers registered");
      } else {
        publisher?.start();
      }
    },
    async shutdown() {
      await runtime?.stop();
      await publisher?.stop();
    },
  };
}
