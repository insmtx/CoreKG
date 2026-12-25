import { ExternalOperationUnknownError } from "../operations/types.js";
import type { Job, JobHandler, JobQueue } from "./types.js";

export interface JobRuntimeOptions {
  queue: JobQueue;
  workerId: string;
  queues: string[];
  handlers: Record<string, JobHandler>;
  concurrency?: number;
  pollIntervalMs?: number;
  /** Must be shorter than the queue lease so a long handler keeps its claim. */
  heartbeatMs?: number;
  /** Exponential backoff capped at one minute by default. */
  backoffMs?: (attempt: number) => number;
  onError?: (error: Error) => void;
}

/** Claims jobs, runs the registered handler and settles each job's state. */
export class JobRuntime {
  private readonly concurrency: number;
  private readonly pollIntervalMs: number;
  private readonly heartbeatMs: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(private readonly options: JobRuntimeOptions) {
    this.concurrency = options.concurrency ?? 1;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    this.heartbeatMs = options.heartbeatMs ?? 10_000;
  }

  /** One claim round; tests and one-shot callers use this instead of start(). */
  async runOnce(): Promise<number> {
    const jobs = await this.options.queue.claim({
      queues: this.options.queues,
      workerId: this.options.workerId,
      limit: this.concurrency,
    });
    await Promise.all(jobs.map((job) => this.execute(job)));
    return jobs.length;
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.running;
  }

  private poll(): void {
    if (this.stopped) {
      return;
    }
    this.running = this.runOnce()
      .catch((error: unknown) => {
        this.options.onError?.(asError(error));
      })
      .then(() => undefined)
      .finally(() => {
        this.running = undefined;
        if (!this.stopped) {
          this.timer = setTimeout(() => this.poll(), this.pollIntervalMs);
        }
      });
  }

  private async execute(job: Job): Promise<void> {
    const handler = this.options.handlers[job.jobType];
    if (handler === undefined) {
      await this.options.queue.retry(
        job.id,
        `no handler for job type ${job.jobType}`,
        this.backoff(job.attempts),
        this.options.workerId,
      );
      return;
    }

    const lease = setInterval(() => {
      void this.options.queue
        .heartbeat(job.id, this.options.workerId)
        .catch((error: unknown) => this.options.onError?.(asError(error)));
    }, this.heartbeatMs);
    lease.unref();

    try {
      await handler(job);
      await this.options.queue.succeed(job.id, this.options.workerId);
    } catch (error) {
      const failure = asError(error);
      // An unknown external result may already have produced a side effect;
      // retrying automatically could duplicate billing or resources.
      if (error instanceof ExternalOperationUnknownError) {
        await this.options.queue.fail(job.id, failure.message, this.options.workerId);
      } else {
        await this.options.queue.retry(
          job.id,
          failure.message,
          this.backoff(job.attempts),
          this.options.workerId,
        );
      }
    } finally {
      clearInterval(lease);
    }
  }

  private backoff(attempt: number): number {
    if (this.options.backoffMs !== undefined) {
      return this.options.backoffMs(attempt);
    }
    return Math.min(60_000, 1_000 * 2 ** Math.max(0, attempt - 1));
  }
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
