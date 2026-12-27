import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  ConsumerRegistry,
  JobRuntime,
  OutboxPublisher,
  PostgresJobQueue,
  createDb,
  destroyDb,
  loadServerConfig,
  runMigrations,
  shutdownTelemetry,
  startTelemetry,
} from "@corekg/framework";
import { createWorkerComponents } from "./handlers.js";
import { startLeaseRecovery } from "./lease-recovery.js";

const config = loadServerConfig("workers");
if (config.databaseUrl === undefined) {
  throw new Error("DATABASE_URL is required for the worker");
}

// Worker metrics are opt-in per process; default to 9465 so a co-located backend
// can keep the standard 9464 Prometheus port.
if (process.env.METRICS_PORT === undefined) {
  process.env.METRICS_PORT = process.env.WORKER_METRICS_PORT ?? "9465";
}
startTelemetry({ service: "corekg-worker" });

const db = createDb(config.databaseUrl);
const migrationsDir =
  config.migrationsDir ?? join(import.meta.dirname, "../../../../database/migrations");
if (existsSync(migrationsDir)) {
  await runMigrations(db, migrationsDir);
}

const components = createWorkerComponents(db);
components.start();
const leaseRecoveryIntervalMs = Number(process.env.PIPELINE_RECOVERY_INTERVAL_MS ?? 60_000);
const stopLeaseRecovery =
  Number.isFinite(leaseRecoveryIntervalMs) && leaseRecoveryIntervalMs > 0
    ? startLeaseRecovery({
        recover: () => components.orchestrator.recoverExpiredAttempts(),
        intervalMs: leaseRecoveryIntervalMs,
        onError: (error) => console.error("pipeline lease recovery error", error),
      })
    : () => undefined;
const handlers = components.handlers;
// `parse` is claimed by the Python pipeline via the internal parse API; the TS
// worker owns excel/document parsing, indexing and the other queues.
const queues = (
  process.env.JOB_QUEUES ??
  "parse_excel,parse_document,source_sync,index,extract,resolve,graph.index,maintenance,memory,search_projection"
)
  .split(",")
  .map((queue) => queue.trim())
  .filter(Boolean);
const runtime = new JobRuntime({
  queue: new PostgresJobQueue(db),
  workerId: `${hostname()}-${process.pid}`,
  queues,
  handlers,
  concurrency: Number(process.env.JOB_CONCURRENCY ?? 2),
  onError: (error) => console.error("job runtime error", error),
});
if (Object.keys(handlers).length > 0) {
  runtime.start();
}

const registry = new ConsumerRegistry();
components.registerConsumers(registry);
const publisher = new OutboxPublisher({
  db,
  registry,
  onError: (error) => console.error("outbox publisher error", error),
});
if (registry.size > 0) {
  publisher.start();
}

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) {
    return;
  }
  closing = true;
  stopLeaseRecovery();
  await runtime.stop();
  await publisher.stop();
  await components.close();
  await destroyDb(db);
  await shutdownTelemetry();
}

process.once("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
process.once("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});

console.log(`workers started: queues=${queues.join(",")} handlers=${Object.keys(handlers).length}`);
