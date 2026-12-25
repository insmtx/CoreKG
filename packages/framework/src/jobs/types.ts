export type JobStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "retrying"
  | "dead_letter"
  | "canceled";

export interface Job {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  queue: string;
  jobType: string;
  payload: unknown;
  status: JobStatus;
  priority: number;
  idempotencyKey: string;
  attempts: number;
  maxAttempts: number;
  availableAt: Date;
  lockedAt: Date | null;
  lockedBy: string;
  leaseExpiresAt: Date | null;
  lastError: string;
  deadLetterAt: Date | null;
  cancelRequested: boolean;
  progress: number;
  traceId: string;
  createdBy: number;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
}

export interface SubmitJobInput {
  queue: string;
  jobType: string;
  orgId?: number;
  namespaceId?: number;
  payload?: unknown;
  priority?: number;
  idempotencyKey?: string;
  maxAttempts?: number;
  availableAt?: Date;
  traceId?: string;
  createdBy?: number;
}

export interface SubmitJobResult {
  job: Job;
  /** False when an idempotency key resolved to the job already stored. */
  created: boolean;
}

export interface ClaimJobsInput {
  queues: string[];
  workerId: string;
  limit: number;
  /** Lease override for long jobs; defaults to the queue option (30s). */
  leaseMs?: number;
}

export interface DeadLettersInput {
  queue?: string;
  limit: number;
}

export interface ListJobsInput {
  orgId: number;
  namespaceId: number;
  status?: JobStatus;
  queue?: string;
  jobType?: string;
  /** Internal id of the last job on the previous page. */
  cursor?: number;
  limit?: number;
}

export interface JobListPage {
  items: Job[];
  nextCursor: string | null;
}

export interface JobQueue {
  submit(input: SubmitJobInput): Promise<SubmitJobResult>;
  claim(input: ClaimJobsInput): Promise<Job[]>;
  heartbeat(jobId: number, workerId: string): Promise<void>;
  succeed(jobId: number, workerId: string): Promise<void>;
  retry(jobId: number, error: string, backoffMs: number, workerId: string): Promise<void>;
  fail(jobId: number, error: string, workerId: string): Promise<void>;
  cancel(jobId: number): Promise<void>;
  deadLetters(input: DeadLettersInput): Promise<Job[]>;
  list(input: ListJobsInput): Promise<JobListPage>;
}

export type JobHandler = (job: Job) => Promise<void>;
